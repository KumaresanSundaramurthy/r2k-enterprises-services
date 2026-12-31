/**
 * Phase 8 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for:
 *   Billing (10) + Drive (1) + Security (6) + Task (1) + WebsiteVisitors (1) = 19 tables.
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase8-billing-security-misc.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase8-billing-security-misc.ts
 *   npx ts-node --transpile-only tools/migrate/phase8-billing-security-misc.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase8-billing-security-misc.ts --db=Billing
 *   npx ts-node --transpile-only tools/migrate/phase8-billing-security-misc.ts --table=NotificationsTbl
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

export const PHASE8_TABLES: TableMirrorConfig[] = [

  // ── Billing (10 tables) ───────────────────────────────────────────────────
  {
    dbName: "Billing",
    tableName: "SectorsTbl",
    indexes: [],
  },
  {
    dbName: "Billing",
    tableName: "SectorPlanTbl",
    indexes: [
      { key: { SectorUID: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SubscriptionPlansTbl",
    indexes: [
      { key: { SectorUID: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SectorPlanModulesTbl",
    /* composite PK: (SectorUID, PlanUID, ModuleUID) — no single auto-inc column */
    pkColumns: ["SectorUID", "PlanUID", "ModuleUID"],
    indexes: [
      { key: { PlanUID: 1 } },
      { key: { ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SectorPlanModuleActionsTbl",
    indexes: [
      { key: { PlanUID: 1 } },
      { key: { SectorPlanModuleUID: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "OrgSubscriptionTbl",
    /* subscription.repository.ts: WHERE OrgUID = ? AND Status != 'Cancelled' ORDER BY StartDate DESC */
    indexes: [
      { key: { OrgUID: 1, Status: 1, StartDate: -1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "ScheduledPlanChangeTbl",
    indexes: [
      { key: { OrgUID: 1, Status: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SubscriptionOrdersTbl",
    indexes: [
      { key: { OrgUID: 1, Status: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SubscriptionInvoicesTbl",
    indexes: [
      { key: { OrgUID: 1, Status: 1 } },
      { key: { OrderUID: 1 } },
    ],
  },
  {
    dbName: "Billing",
    tableName: "SubscriptionPaymentsTbl",
    indexes: [
      { key: { OrgUID: 1 } },
      { key: { OrderUID: 1 } },
    ],
  },

  // ── Drive (1 table) ───────────────────────────────────────────────────────
  {
    dbName: "Drive",
    tableName: "DriveItemsTbl",
    /* drive.repository.ts: WHERE OrgUID+UserUID+ParentUID+IsDeleted (folder browse) */
    indexes: [
      { key: { OrgUID: 1, UserUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, ParentUID: 1, IsDeleted: 1 } },
    ],
  },

  // ── Security (6 tables) ───────────────────────────────────────────────────
  {
    dbName: "Security",
    tableName: "NotificationsTbl",
    /* notification.repository.ts: WHERE OrgUID+UserUID+IsRead and ORDER BY CreatedOn DESC per org */
    indexes: [
      { key: { OrgUID: 1, UserUID: 1, IsRead: 1 } },
      { key: { OrgUID: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Security",
    tableName: "CommunicationLogTbl",
    indexes: [
      { key: { OrgUID: 1, EntityUID: 1, EntityType: 1 } },
      { key: { CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Security",
    tableName: "ImportJobsTbl",
    indexes: [
      { key: { OrgUID: 1, Status: 1 } },
      { key: { CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Security",
    tableName: "TransFormDataTbl",
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Security",
    tableName: "UserAuditLogTbl",
    indexes: [
      { key: { OrgUID: 1, UserUID: 1 } },
      { key: { CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Security",
    tableName: "UserLoginAudit",
    indexes: [
      { key: { OrgUID: 1, UserUID: 1 } },
      { key: { IpAddress: 1, CreatedOn: -1 } },
    ],
  },

  // ── Task (1 table) ────────────────────────────────────────────────────────
  {
    dbName: "Task",
    tableName: "TodoTbl",
    /* todos.repository.ts: WHERE OrgUID+IsDeleted, whereIn Status, optional WHERE AssignedToUID */
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, Status: 1 } },
      { key: { OrgUID: 1, AssignedToUID: 1 } },
    ],
  },

  // ── WebsiteVisitors (1 table) ─────────────────────────────────────────────
  {
    dbName: "WebsiteVisitors",
    tableName: "VisitTbl",
    indexes: [
      { key: { OrgUID: 1, CreatedOn: -1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");
  const targets = PHASE8_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching table for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 8 (Billing+Drive+Security+Task+WebsiteVisitors) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification(`Phase 8 — Billing+Drive+Security+Task+WebsiteVisitors (${targets.length} tables)`, report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 8 migration failed:", err);
    process.exit(1);
  });
}
