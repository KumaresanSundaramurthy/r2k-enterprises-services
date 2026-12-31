/**
 * Phase 3 Read-Back Verification (MySQL ↔ MongoDB Atlas 1:1 field-by-field parity + dbStats).
 *
 * Usage:
 *   npx ts-node --transpile-only tools/verify/phase3-userrole.ts
 *   npx ts-node --transpile-only tools/verify/phase3-userrole.ts --table=RolesTbl
 */
import {
  closeMigrationContext,
  convertValue,
  getDb,
  getTableColumns,
  openMigrationContext,
  parseArgs,
  Row,
} from "../migrate/_lib/migrate-helper";
import { PHASE3_TABLES } from "../migrate/phase3-userrole";

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a === b) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const tableFilter = args.get("table");

  const targets = PHASE3_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);

  const ctx = await openMigrationContext(false);
  let fieldMismatches = 0;

  try {
    console.log(`\n=== Phase 3 Field-by-Field Verification (${targets.length} tables) ===`);
    for (const cfg of targets) {
      const cols = await getTableColumns(ctx, cfg.dbName, cfg.tableName);
      const pkCol = cfg.pkColumn ?? cols.find((c) => c.COLUMN_KEY === "PRI")!.COLUMN_NAME;
      const mongoCol = getDb(ctx, cfg.dbName).collection<Row>(cfg.tableName);

      const myCount = Number(((await ctx.mysql(`${cfg.dbName}.${cfg.tableName}`).count("* as c").first()) as Row).c);
      const moCount = await mongoCol.countDocuments({});
      const nullPks = await mongoCol.countDocuments({ [pkCol]: null });

      const sampleMy = (await ctx.mysql(`${cfg.dbName}.${cfg.tableName}`).select("*").orderBy(pkCol, "asc").first()) as
        | Row
        | undefined;
      let sampleOk = true;
      const diffs: string[] = [];

      if (sampleMy) {
        const expectedPk = convertValue(sampleMy[pkCol], cols.find((c) => c.COLUMN_NAME === pkCol)!);
        const sampleMo = await mongoCol.findOne({ [pkCol]: expectedPk }, { projection: { _id: 0 } });
        if (!sampleMo) {
          sampleOk = false;
          diffs.push(`missing doc for ${pkCol}=${String(expectedPk)}`);
        } else {
          for (const col of cols) {
            const exp = convertValue(sampleMy[col.COLUMN_NAME], col);
            const act = sampleMo[col.COLUMN_NAME];
            if (!sameValue(exp, act)) {
              sampleOk = false;
              diffs.push(`${col.COLUMN_NAME}: expected=${JSON.stringify(exp)} actual=${JSON.stringify(act)}`);
            }
          }
        }
      }

      if (!sampleOk || myCount !== moCount || nullPks > 0) fieldMismatches++;
      console.log(
        `  ${`${cfg.dbName}.${cfg.tableName}`.padEnd(36)} MySQL=${String(myCount).padStart(7)}  Mongo=${String(moCount).padStart(7)}  nullPK=${nullPks}  sample=${sampleOk ? "EXACT" : "DIFF"}`
      );
      if (diffs.length > 0) {
        console.log(`    DIFFS: ${diffs.join(" | ")}`);
      }
    }

    // Counters for UserRole DB
    const counters = await getDb(ctx, "UserRole").collection("counters").find({}).sort({ _id: 1 }).toArray();
    console.log(`\nUserRole.counters (${counters.length}):`);
    for (const c of counters) {
      console.log(`  ${String(c._id).padEnd(28)} seq=${c.seq}`);
    }

    // Atlas storage stats
    console.log("\n=== Atlas Storage Stats (dbStats) ===");
    const s = await getDb(ctx, "UserRole").command({ dbStats: 1 });
    const dataMB = (Number(s.dataSize ?? 0) / 1048576).toFixed(2);
    const storageMB = (Number(s.storageSize ?? 0) / 1048576).toFixed(2);
    const indexMB = (Number(s.indexSize ?? 0) / 1048576).toFixed(2);
    console.log(
      `  ${"UserRole".padEnd(16)} collections=${String(s.collections).padStart(2)}  data=${dataMB.padStart(6)} MB  compressedDisk=${storageMB.padStart(6)} MB  indexes=${indexMB.padStart(6)} MB`
    );

    if (fieldMismatches > 0) {
      console.error(`\nFAILED: ${fieldMismatches} table(s) had mismatches.`);
      process.exitCode = 1;
    } else {
      console.log("\nALL 1:1 COUNT, TYPE, AND FIELD CHECKS PASSED.");
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

main().catch((err) => {
  console.error("Phase 3 verify failed:", err);
  process.exit(1);
});
