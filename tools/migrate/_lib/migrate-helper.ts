import "dotenv/config";
import Knex, { Knex as KnexType } from "knex";
import mongoose from "mongoose";
import type { AnyBulkWriteOperation, IndexSpecification, CreateIndexesOptions } from "mongodb";

export type Row = Record<string, unknown>;

export interface ColumnMeta {
  COLUMN_NAME: string;
  DATA_TYPE: string;
  COLUMN_TYPE: string;
  COLUMN_KEY: string;
  EXTRA: string;
}

export interface MigrationContext {
  mysql: KnexType;
  mongo: typeof mongoose;
  dryRun: boolean;
}

export interface TableMirrorConfig {
  /** Exact MySQL database name = exact MongoDB database name (e.g. "Global"). */
  dbName: string;
  /** Exact MySQL table name = exact MongoDB collection name (e.g. "TaxDetailsTbl"). */
  tableName: string;
  /** Single primary key column (auto-detected from MySQL if omitted and pkColumns not given). */
  pkColumn?: string;
  /** Composite primary key columns (use when the table has no single auto-inc PK). */
  pkColumns?: string[];
  /** Additional indexes to ensure on the target MongoDB collection. */
  indexes?: Array<{ key: IndexSpecification; options?: CreateIndexesOptions }>;
  /** Batch size for streaming/bulk upserts (default 2000). */
  batchSize?: number;
}

/** Opens MySQL (read) and MongoDB Atlas connections for migration and verification scripts. */
export async function openMigrationContext(dryRun = false): Promise<MigrationContext> {
  const mongoUri = (process.env.MONGODB_URI || "").trim();
  if (!mongoUri) throw new Error("MONGODB_URI is not set in .env");

  const mysql = Knex({
    client: "mysql2",
    connection: {
      host: process.env.READ_DB_HOSTNAME,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      ssl: { rejectUnauthorized: false },
      typeCast: (field) => {
        if (field.type === "BIT") {
          const buf = field.buffer();
          if (buf === null) return null;
          let value = BigInt(0);
          for (const byte of buf) value = (value << BigInt(8)) | BigInt(byte);
          return value.toString();
        }
        if (field.type === "JSON") return field.string("utf8");
        return field.string();
      },
    },
    pool: { min: 0, max: 2 },
  });

  await mongoose.connect(mongoUri, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
  return { mysql, mongo: mongoose, dryRun };
}

/** Closes both MySQL and MongoDB connections cleanly. */
export async function closeMigrationContext(ctx: MigrationContext): Promise<void> {
  await Promise.allSettled([ctx.mysql.destroy(), ctx.mongo.disconnect()]);
}

/** Returns native MongoDB Db handle for the exact database name. */
export function getDb(ctx: MigrationContext, dbName: string) {
  return ctx.mongo.connection.useDb(dbName, { useCache: true }).db!;
}

/** Fetches ordered MySQL column metadata for exact type conversion. */
export async function getTableColumns(ctx: MigrationContext, dbName: string, tableName: string): Promise<ColumnMeta[]> {
  return (await ctx.mysql("information_schema.COLUMNS")
    .select("COLUMN_NAME", "DATA_TYPE", "COLUMN_TYPE", "COLUMN_KEY", "EXTRA")
    .where({ TABLE_SCHEMA: dbName, TABLE_NAME: tableName })
    .orderBy("ORDINAL_POSITION", "asc")) as ColumnMeta[];
}

/**
 * Converts a raw MySQL column value into the best-fit native MongoDB BSON type
 * while keeping the exact original PascalCase / table column name.
 */
export function convertValue(val: unknown, col: ColumnMeta): unknown {
  if (val === null || val === undefined) return null;
  const dataType = col.DATA_TYPE.toLowerCase();
  const colType = col.COLUMN_TYPE.toLowerCase();

  // BIT(1) or TINYINT(1) -> boolean
  if ((dataType === "bit" && colType === "bit(1)") || (dataType === "tinyint" && colType.startsWith("tinyint(1)"))) {
    const s = String(val).trim();
    if (s === "") return null;
    return s === "1" || s.toLowerCase() === "true";
  }

  // Numeric columns -> JavaScript Number (stored as int32/int64/double in BSON)
  if (["tinyint", "smallint", "mediumint", "int", "integer", "bigint", "decimal", "numeric", "float", "double"].includes(dataType)) {
    const s = String(val).trim();
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : val;
  }

  // Date/Time columns -> native BSON Date (UTC)
  if (["datetime", "timestamp", "date"].includes(dataType)) {
    const s = String(val).trim();
    if (!s || s.startsWith("0000-00-00")) return null;
    const iso = s.includes("T") ? s : s.length === 10 ? `${s}T00:00:00Z` : `${s.replace(" ", "T")}Z`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // JSON columns -> native object/array
  if (dataType === "json") {
    if (typeof val === "object") return val;
    try {
      return JSON.parse(String(val));
    } catch {
      return val;
    }
  }

  return String(val);
}

/** Syncs `<dbName>.counters[_id = counterName]` to at least `maxValue` without ever decreasing it. */
export async function syncCounter(ctx: MigrationContext, dbName: string, counterName: string, maxValue: number): Promise<void> {
  if (ctx.dryRun) return;
  const col = getDb(ctx, dbName).collection<{ _id: string; seq: number }>("counters");
  await col.updateOne({ _id: counterName }, { $max: { seq: Math.max(0, Math.trunc(maxValue)) } }, { upsert: true });
}

/**
 * Mirrors one MySQL table 1:1 into MongoDB with:
 * - exact same database name (`dbName`)
 * - exact same collection name (`tableName`)
 * - exact same column names (PascalCase preserved)
 * - best-fit native MongoDB BSON types (`boolean`, `number`, `Date`, `string`, `object`)
 * - batched idempotent upserts keyed by the table's primary key
 * - unique PK index + optional secondary indexes
 * - `<dbName>.counters` sync for auto-increment numeric PKs
 */
export async function mirrorTable(ctx: MigrationContext, cfg: TableMirrorConfig): Promise<{
  dbName: string;
  tableName: string;
  mysqlCount: number;
  mongoCount: number;
  pkColumn: string;
  isNumericAutoInc: boolean;
  maxPk: number | null;
}> {
  const { dbName, tableName, batchSize = 2000 } = cfg;
  const cols = await getTableColumns(ctx, dbName, tableName);
  if (cols.length === 0) throw new Error(`MySQL table ${dbName}.${tableName} not found.`);

  /* ── Composite PK path ─────────────────────────────────────────────────── */
  if (cfg.pkColumns && cfg.pkColumns.length > 1) {
    const mysqlCountRow = (await ctx.mysql(`${dbName}.${tableName}`).count("* as c").first()) as Row;
    const mysqlCount = Number(mysqlCountRow.c);
    const mongoDb = getDb(ctx, dbName);
    const mongoCol = mongoDb.collection<Row>(tableName);

    if (!ctx.dryRun) {
      // Unique compound index for the composite PK
      const compoundKey = Object.fromEntries(cfg.pkColumns.map((c) => [c, 1]));
      const indexName = `uq_${cfg.pkColumns.join("_")}`;
      await mongoCol.createIndex(compoundKey, { unique: true, name: indexName });
      for (const idx of cfg.indexes ?? []) {
        await mongoCol.createIndex(idx.key, idx.options ?? {});
      }
    }

    let processed = 0;
    let offset = 0;
    while (processed < mysqlCount) {
      const rows = (await ctx.mysql(`${dbName}.${tableName}`).select("*").orderBy(cfg.pkColumns[0], "asc").limit(batchSize).offset(offset)) as Row[];
      if (rows.length === 0) break;
      const ops: AnyBulkWriteOperation<Row>[] = [];
      for (const row of rows) {
        const doc: Row = {};
        for (const col of cols) {
          doc[col.COLUMN_NAME] = convertValue(row[col.COLUMN_NAME], col);
        }
        const filter = Object.fromEntries(cfg.pkColumns!.map((c) => [c, doc[c]]));
        ops.push({ updateOne: { filter, update: { $set: doc }, upsert: true } });
      }
      if (!ctx.dryRun && ops.length > 0) {
        await mongoCol.bulkWrite(ops, { ordered: false });
      }
      processed += rows.length;
      offset += rows.length;
      if (mysqlCount > batchSize) {
        console.log(`    ${dbName}.${tableName}: ${processed}/${mysqlCount} rows${ctx.dryRun ? " (dry-run)" : ""}`);
      }
    }

    const mongoCount = ctx.dryRun ? processed : await mongoCol.countDocuments({});
    const pkLabel = cfg.pkColumns.join("+");
    console.log(`  ${`${dbName}.${tableName}`.padEnd(36)} MySQL=${String(mysqlCount).padStart(7)}  Mongo=${String(mongoCount).padStart(7)}  pk=(${pkLabel})`);
    return { dbName, tableName, mysqlCount, mongoCount, pkColumn: pkLabel, isNumericAutoInc: false, maxPk: null };
  }

  /* ── Single PK path (original logic) ──────────────────────────────────── */
  const pkMeta = cfg.pkColumn
    ? cols.find((c) => c.COLUMN_NAME === cfg.pkColumn)
    : cols.find((c) => c.COLUMN_KEY === "PRI");
  if (!pkMeta) throw new Error(`No primary key found on ${dbName}.${tableName}. Specify pkColumn.`);

  const pkColumn = pkMeta.COLUMN_NAME;
  const isNumericAutoInc =
    pkMeta.EXTRA.toLowerCase().includes("auto_increment") ||
    ["tinyint", "smallint", "mediumint", "int", "integer", "bigint"].includes(pkMeta.DATA_TYPE.toLowerCase());

  const mysqlCountRow = (await ctx.mysql(`${dbName}.${tableName}`).count("* as c").first()) as Row;
  const mysqlCount = Number(mysqlCountRow.c);

  const mongoDb = getDb(ctx, dbName);
  const mongoCol = mongoDb.collection<Row>(tableName);

  // Create unique PK index BEFORE bulk upserts so every upsert hits the index
  if (!ctx.dryRun) {
    await mongoCol.createIndex({ [pkColumn]: 1 }, { unique: true, name: `uq_${pkColumn}` });
    for (const idx of cfg.indexes ?? []) {
      await mongoCol.createIndex(idx.key, idx.options ?? {});
    }
  }

  let maxPk = 0;
  let processed = 0;
  let offset = 0;
  let lastPk: number | null = null;

  while (processed < mysqlCount) {
    const q = ctx.mysql(`${dbName}.${tableName}`).select("*").orderBy(pkColumn, "asc").limit(batchSize);
    if (isNumericAutoInc && lastPk !== null) {
      q.where(pkColumn, ">", lastPk);
    } else if (!isNumericAutoInc) {
      q.offset(offset);
    }

    const rows = (await q) as Row[];
    if (rows.length === 0) break;

    const ops: AnyBulkWriteOperation<Row>[] = [];
    for (const row of rows) {
      const doc: Row = {};
      for (const col of cols) {
        doc[col.COLUMN_NAME] = convertValue(row[col.COLUMN_NAME], col);
      }
      const pkVal = doc[pkColumn];
      if (isNumericAutoInc && typeof pkVal === "number") {
        if (pkVal > maxPk) maxPk = pkVal;
        lastPk = pkVal;
      }
      ops.push({
        updateOne: {
          filter: { [pkColumn]: pkVal },
          update: { $set: doc },
          upsert: true,
        },
      });
    }

    if (!ctx.dryRun && ops.length > 0) {
      await mongoCol.bulkWrite(ops, { ordered: false });
    }

    processed += rows.length;
    offset += rows.length;
    if (mysqlCount > batchSize) {
      console.log(`    ${dbName}.${tableName}: ${processed}/${mysqlCount} rows${ctx.dryRun ? " (dry-run)" : ""}`);
    }
  }

  if (isNumericAutoInc && pkMeta.EXTRA.toLowerCase().includes("auto_increment")) {
    await syncCounter(ctx, dbName, pkColumn, maxPk);
  }

  const mongoCount = ctx.dryRun ? processed : await mongoCol.countDocuments({});
  console.log(
    `  ${`${dbName}.${tableName}`.padEnd(36)} MySQL=${String(mysqlCount).padStart(7)}  Mongo=${String(mongoCount).padStart(7)}  pk=${pkColumn}${isNumericAutoInc ? ` (max=${maxPk})` : ""}`
  );

  return {
    dbName,
    tableName,
    mysqlCount,
    mongoCount,
    pkColumn,
    isNumericAutoInc,
    maxPk: isNumericAutoInc ? maxPk : null,
  };
}

/** Prints a formatted migration verification summary table. */
export function printVerification(
  title: string,
  rows: Array<{ target: string; mysqlCount: number; mongoCount: number; status: string }>
): void {
  console.log(`\n=== Verification Report: ${title} ===`);
  for (const r of rows) {
    console.log(
      `  ${r.target.padEnd(36)} MySQL=${String(r.mysqlCount).padStart(7)}  Mongo=${String(r.mongoCount).padStart(7)}  [${r.status}]`
    );
  }
  console.log("");
}

/** Parses CLI flags (`--dry-run`, `--verify-only`, `--db=Global`, `--table=TaxDetailsTbl`, `--org=1`). */
export function parseArgs(argv = process.argv.slice(2)) {
  const flags = new Set<string>();
  const kv = new Map<string, string>();
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq > 0) kv.set(arg.slice(2, eq), arg.slice(eq + 1));
    else flags.add(arg.slice(2));
  }
  return {
    dryRun: flags.has("dry-run"),
    verifyOnly: flags.has("verify-only"),
    get: (key: string) => kv.get(key),
    has: (key: string) => flags.has(key),
  };
}
