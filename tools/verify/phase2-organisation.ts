/**
 * Phase 2 Read-Back Verification (MySQL ↔ MongoDB Atlas parity + post-test doc inspector).
 *
 * Usage:
 *   npx ts-node --transpile-only tools/verify/phase2-organisation.ts
 *   npx ts-node --transpile-only tools/verify/phase2-organisation.ts --org=1
 *   npx ts-node --transpile-only tools/verify/phase2-organisation.ts --org=1 --table=BranchesTbl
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
import { PHASE2_TABLES } from "../migrate/phase2-organisation";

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
  const orgParam = args.get("org");
  const tableFilter = args.get("table");
  const ctx = await openMigrationContext(false);

  try {
    if (orgParam) {
      const orgUID = Number(orgParam);
      const db = getDb(ctx, "Organisation");
      const targets = tableFilter ? [tableFilter] : ["OrganisationTbl", "OrgAddressTbl", "BranchesTbl"];
      console.log(`\n=== MongoDB Organisation Snapshot for OrgUID=${orgUID} ===`);
      for (const name of targets) {
        const docs = await db.collection(name).find({ OrgUID: orgUID }, { projection: { _id: 0 } }).toArray();
        console.log(`\n-- Organisation.${name} (${docs.length} doc(s)) --`);
        console.log(JSON.stringify(docs, null, 2));
      }
      return;
    }

    const targets = PHASE2_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);
    let mismatches = 0;

    console.log(`\n=== Phase 2 Field-by-Field Verification (${targets.length} tables) ===`);
    for (const cfg of targets) {
      const cols = await getTableColumns(ctx, cfg.dbName, cfg.tableName);
      const pkCol = cols.find((c) => c.COLUMN_KEY === "PRI")!.COLUMN_NAME;
      const mongoCol = getDb(ctx, cfg.dbName).collection<Row>(cfg.tableName);

      const myCount = Number(((await ctx.mysql(`${cfg.dbName}.${cfg.tableName}`).count("* as c").first()) as Row).c);
      const moCount = await mongoCol.countDocuments({});
      const nullPks = await mongoCol.countDocuments({ [pkCol]: null });

      const sampleRows = (await ctx.mysql(`${cfg.dbName}.${cfg.tableName}`).select("*").orderBy(pkCol, "asc")) as Row[];
      let allOk = true;
      const diffs: string[] = [];

      for (const sampleMy of sampleRows) {
        const expectedPk = convertValue(sampleMy[pkCol], cols.find((c) => c.COLUMN_NAME === pkCol)!);
        const sampleMo = await mongoCol.findOne({ [pkCol]: expectedPk }, { projection: { _id: 0 } });
        if (!sampleMo) {
          allOk = false;
          diffs.push(`missing ${pkCol}=${String(expectedPk)}`);
          continue;
        }
        for (const col of cols) {
          const exp = convertValue(sampleMy[col.COLUMN_NAME], col);
          const act = sampleMo[col.COLUMN_NAME];
          if (!sameValue(exp, act)) {
            allOk = false;
            diffs.push(`${pkCol}=${String(expectedPk)}.${col.COLUMN_NAME}: exp=${JSON.stringify(exp)} act=${JSON.stringify(act)}`);
          }
        }
      }

      if (!allOk || myCount !== moCount || nullPks > 0) mismatches++;
      console.log(
        `  ${`${cfg.dbName}.${cfg.tableName}`.padEnd(36)} MySQL=${String(myCount).padStart(5)}  Mongo=${String(moCount).padStart(5)}  nullPK=${nullPks}  allRows=${allOk ? "EXACT" : "DIFF"}`
      );
      if (diffs.length > 0) console.log(`    DIFFS: ${diffs.slice(0, 5).join(" | ")}`);
    }

    const counters = await getDb(ctx, "Organisation").collection("counters").find({}).sort({ _id: 1 }).toArray();
    console.log(`\nOrganisation.counters (${counters.length}):`);
    for (const c of counters) {
      console.log(`  ${String(c._id).padEnd(28)} seq=${c.seq}`);
    }

    const s = await getDb(ctx, "Organisation").command({ dbStats: 1 });
    console.log(
      `\nAtlas Organisation dbStats: collections=${s.collections}  data=${(Number(s.dataSize) / 1048576).toFixed(3)} MB  disk=${(Number(s.storageSize) / 1048576).toFixed(3)} MB  indexes=${(Number(s.indexSize) / 1048576).toFixed(3)} MB`
    );

    if (mismatches > 0) {
      console.error(`\nFAILED: ${mismatches} table(s) had mismatches.`);
      process.exitCode = 1;
    } else {
      console.log("\nALL PHASE 2 COUNT, TYPE, AND FULL-ROW FIELD CHECKS PASSED.");
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

main().catch((err) => {
  console.error("Phase 2 verify failed:", err);
  process.exit(1);
});
