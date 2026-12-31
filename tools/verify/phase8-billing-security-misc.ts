/**
 * Phase 8 Verification — Billing + Drive + Security + Task + WebsiteVisitors (19 tables).
 *
 * Usage:
 *   npx ts-node --transpile-only tools/verify/phase8-billing-security-misc.ts
 *   npx ts-node --transpile-only tools/verify/phase8-billing-security-misc.ts --db=Security
 */
import {
  closeMigrationContext,
  getDb,
  openMigrationContext,
  parseArgs,
  printVerification,
  Row,
} from "../migrate/_lib/migrate-helper";
import { PHASE8_TABLES } from "../migrate/phase8-billing-security-misc";

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");
  const targets = PHASE8_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching tables for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(false);
  console.log(`Phase 8 verification started: ${targets.length} table(s)\n`);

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

  printVerification(`Phase 8 — Billing+Drive+Security+Task+WebsiteVisitors (${targets.length} tables)`, report);
  if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Phase 8 verification failed:", err);
  process.exit(1);
});
