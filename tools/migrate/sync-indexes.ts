/**
 * sync-indexes.ts — Apply all MongoDB indexes defined in phase files (3–8) without re-migrating data.
 *
 * Uses createIndex() which is idempotent: existing identical indexes are skipped,
 * new ones are created. Runs against every collection defined in all 6 phase configs.
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/sync-indexes.ts
 *   npx ts-node --transpile-only tools/migrate/sync-indexes.ts --db=Transaction
 *   npx ts-node --transpile-only tools/migrate/sync-indexes.ts --table=PaymentsTbl
 */
import { closeMigrationContext, getDb, openMigrationContext, parseArgs, TableMirrorConfig } from "./_lib/migrate-helper";
import { PHASE3_TABLES } from "./phase3-userrole";
import { PHASE4_TABLES } from "./phase4-users";
import { PHASE5_TABLES } from "./phase5-settings";
import { PHASE6_TABLES } from "./phase6-cvp";
import { PHASE7_TABLES } from "./phase7-transaction-accounting";
import { PHASE8_TABLES } from "./phase8-billing-security-misc";

const ALL_TABLES: TableMirrorConfig[] = [
  ...PHASE3_TABLES,
  ...PHASE4_TABLES,
  ...PHASE5_TABLES,
  ...PHASE6_TABLES,
  ...PHASE7_TABLES,
  ...PHASE8_TABLES,
];

interface IndexResult {
  target: string;
  indexName: string;
  status: "created" | "exists" | "error";
  error?: string;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");

  const targets = ALL_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching tables for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(false);
  console.log(`\nSync indexes: ${targets.length} collection(s)\n`);

  const results: IndexResult[] = [];
  let created = 0;
  let skipped = 0;
  let errors = 0;

  try {
    for (const cfg of targets) {
      const col = getDb(ctx, cfg.dbName).collection(cfg.tableName);
      const target = `${cfg.dbName}.${cfg.tableName}`;

      /* ── PK unique index ─────────────────────────────────────────────── */
      if (cfg.pkColumns && cfg.pkColumns.length > 1) {
        // Composite PK
        const compoundKey = Object.fromEntries(cfg.pkColumns.map((c) => [c, 1]));
        const indexName = `uq_${cfg.pkColumns.join("_")}`;
        try {
          const existing = await col.indexExists(indexName);
          if (existing) {
            results.push({ target, indexName, status: "exists" });
            skipped++;
          } else {
            await col.createIndex(compoundKey, { unique: true, name: indexName });
            results.push({ target, indexName, status: "created" });
            created++;
          }
        } catch (e: any) {
          results.push({ target, indexName, status: "error", error: e.message });
          errors++;
        }
      }
      /* Note: single-column PK uq_<pkColumn> was created by mirrorTable() during migration.
         We skip re-creating it here to avoid conflicts with the existing unique index. */

      /* ── Secondary indexes ───────────────────────────────────────────── */
      for (const idx of cfg.indexes ?? []) {
        const fields = Object.keys(idx.key);
        const isUnique = idx.options?.unique === true;
        const hasPartial = !!idx.options?.partialFilterExpression;
        const autoName = fields.map((f) => `${f}_${(idx.key as any)[f]}`).join("_");
        const indexName = (idx.options as any)?.name ?? autoName;

        try {
          const existing = await col.indexExists(indexName);
          if (existing) {
            results.push({ target, indexName, status: "exists" });
            skipped++;
          } else {
            const opts: Record<string, any> = { name: indexName };
            if (isUnique) opts.unique = true;
            if (idx.options?.partialFilterExpression) opts.partialFilterExpression = idx.options.partialFilterExpression;
            await col.createIndex(idx.key, opts);
            results.push({ target, indexName, status: "created" });
            created++;
          }
        } catch (e: any) {
          results.push({ target, indexName, status: "error", error: e.message });
          errors++;
        }
      }
    }
  } finally {
    await closeMigrationContext(ctx);
  }

  /* ── Report ─────────────────────────────────────────────────────────── */
  console.log("=== Index Sync Report ===\n");

  let lastTarget = "";
  for (const r of results) {
    if (r.target !== lastTarget) {
      console.log(`  ${r.target}`);
      lastTarget = r.target;
    }
    const icon = r.status === "created" ? "✓" : r.status === "exists" ? "·" : "✗";
    const msg = r.status === "error" ? `  ← ${r.error}` : "";
    console.log(`    ${icon} ${r.indexName}${msg}`);
  }

  console.log(`\nSummary: ${created} created, ${skipped} already existed, ${errors} errors`);
  if (errors > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("sync-indexes failed:", err);
  process.exit(1);
});
