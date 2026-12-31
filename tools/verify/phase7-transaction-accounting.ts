/**
 * Phase 7 Verification — Transaction + Accounting (49 tables).
 *
 * Usage:
 *   npx ts-node --transpile-only tools/verify/phase7-transaction-accounting.ts
 *   npx ts-node --transpile-only tools/verify/phase7-transaction-accounting.ts --db=Transaction
 */
import {
  closeMigrationContext,
  getDb,
  openMigrationContext,
  parseArgs,
  printVerification,
  Row,
} from "../migrate/_lib/migrate-helper";
import { PHASE7_TABLES } from "../migrate/phase7-transaction-accounting";

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");
  const targets = PHASE7_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching tables for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(false);
  console.log(`Phase 7 (Transaction+Accounting) verification started: ${targets.length} table(s)\n`);

  const report: Array<{ target: string; mysqlCount: number; mongoCount: number; status: string }> = [];

  try {
    for (const cfg of targets) {
      const my = Number(((await ctx.mysql(`${cfg.dbName}.${cfg.tableName}`).count("* as c").first()) as Row).c);
      const mo = await getDb(ctx, cfg.dbName).collection(cfg.tableName).countDocuments({});
      report.push({
        target: `${cfg.dbName}.${cfg.tableName}`,
        mysqlCount: my,
        mongoCount: mo,
        status: my === mo ? "MATCH" : "MISMATCH",
      });
    }
  } finally {
    await closeMigrationContext(ctx);
  }

  printVerification(`Phase 7 — Transaction+Accounting (${targets.length} tables)`, report);
  if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Phase 7 verification failed:", err);
  process.exit(1);
});
