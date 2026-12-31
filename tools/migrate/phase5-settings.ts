/**
 * Phase 5 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for all 14 `Settings` tables:
 *   - OrgSettingsTbl
 *   - OrgProductSettingsTbl
 *   - TransactionSettingsTbl
 *   - TransactionPrefixTbl
 *   - MessageTemplatesTbl
 *   - PrintThemeConfigTbl
 *   - PrintTemplatesTbl
 *   - ThermalPrintConfigTbl
 *   - OrgCreditSettingsTbl
 *   - ReminderRulesTbl
 *   - AdditionalChargesTbl
 *   - WorkflowRulesTbl
 *   - WorkflowConditionsTbl
 *   - WorkflowActionsTbl
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase5-settings.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase5-settings.ts
 *   npx ts-node --transpile-only tools/migrate/phase5-settings.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase5-settings.ts --table=OrgSettingsTbl
 */
import {
  closeMigrationContext,
  getDb,
  mirrorTable,
  openMigrationContext,
  parseArgs,
  printVerification,
  Row,
  TableMirrorConfig,
} from "./_lib/migrate-helper";

export const PHASE5_TABLES: TableMirrorConfig[] = [
  {
    dbName: "Settings",
    tableName: "OrgSettingsTbl",
    indexes: [
      { key: { OrgUID: 1 }, options: { unique: true } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "OrgProductSettingsTbl",
    /* OrgUID is the PK — mirrorTable already creates uq_OrgUID; no extra index needed */
    indexes: [],
  },
  {
    dbName: "Settings",
    tableName: "TransactionSettingsTbl",
    indexes: [
      { key: { OrgUID: 1 }, options: { unique: true } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "TransactionPrefixTbl",
    /* MySQL allows duplicate (OrgUID, ModuleUID) — keep as non-unique */
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "MessageTemplatesTbl",
    /* OrgUID prefix is covered by the compound; no need for a standalone { OrgUID } */
    indexes: [
      { key: { OrgUID: 1, TemplateType: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "PrintThemeConfigTbl",
    /* OrgUID prefix is covered by the compound */
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "PrintTemplatesTbl",
    /* OrgUID prefix is covered by the compound */
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "ThermalPrintConfigTbl",
    /* OrgUID prefix is covered by the compound */
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "OrgCreditSettingsTbl",
    /* one row per org */
    indexes: [
      { key: { OrgUID: 1 }, options: { unique: true } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "ReminderRulesTbl",
    indexes: [
      { key: { OrgUID: 1, IsActive: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "AdditionalChargesTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "WorkflowRulesTbl",
    indexes: [
      { key: { OrgUID: 1, IsActive: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "WorkflowConditionsTbl",
    indexes: [
      { key: { WorkflowRuleUID: 1 } },
    ],
  },
  {
    dbName: "Settings",
    tableName: "WorkflowActionsTbl",
    indexes: [
      { key: { WorkflowRuleUID: 1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const tableFilter = args.get("table");
  const targets = PHASE5_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);
  if (targets.length === 0) throw new Error(`No matching table for table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 5 (Settings 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
  );

  try {
    if (!args.verifyOnly) {
      for (const cfg of targets) {
        await mirrorTable(ctx, cfg);
      }
    }

    if (!args.dryRun) {
      const report: Array<{ target: string; mysqlCount: number; mongoCount: number; status: string }> = [];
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
      printVerification("Phase 5 — Settings (14 tables)", report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 5 migration failed:", err);
    process.exit(1);
  });
}
