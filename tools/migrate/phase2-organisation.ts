/**
 * Phase 2 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for the remaining 8 `Organisation` tables:
 *   - OrganisationTbl
 *   - OrgAddressTbl
 *   - BranchesTbl
 *   - OrgBankAccountsTbl
 *   - CostCenterTbl
 *   - DepartmentTbl
 *   - DesignationTbl
 *   - HolidayTbl
 * (The 4 reference tables BranchTypesTbl, OrgBusinessRegTypeTbl, OrgBusinessTypeTbl, OrgIndustryTypeTbl
 *  were already migrated in Phase 1.)
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase2-organisation.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase2-organisation.ts
 *   npx ts-node --transpile-only tools/migrate/phase2-organisation.ts --verify-only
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

export const PHASE2_TABLES: TableMirrorConfig[] = [
  {
    dbName: "Organisation",
    tableName: "OrganisationTbl",
    indexes: [
      { key: { MobileNumber: 1 }, options: { unique: true, partialFilterExpression: { MobileNumber: { $type: "string", $gt: "" } } } },
      { key: { EmailAddress: 1 }, options: { unique: true, partialFilterExpression: { EmailAddress: { $type: "string", $gt: "" } } } },
      { key: { GSTIN: 1 }, options: { unique: true, partialFilterExpression: { GSTIN: { $type: "string", $gt: "" } } } },
      { key: { IsActive: 1, IsDeleted: 1 } },
      { key: { OrgToken: 1 } },
      { key: { SectorUID: 1 } },
    ],
  },
  {
    dbName: "Organisation",
    tableName: "OrgAddressTbl",
    indexes: [{ key: { OrgUID: 1, AddressType: 1, IsActive: 1, IsDeleted: 1 } }],
  },
  {
    dbName: "Organisation",
    tableName: "BranchesTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, IsHeadOffice: -1, Name: 1 } },
      { key: { OrgUID: 1, BranchCode: 1, IsDeleted: 1 } },
      { key: { BranchTypeUID: 1 } },
    ],
  },
  {
    dbName: "Organisation",
    tableName: "OrgBankAccountsTbl",
    indexes: [{ key: { OrgUID: 1, IsDeleted: 1, IsActive: 1 } }],
  },
  {
    dbName: "Organisation",
    tableName: "CostCenterTbl",
    indexes: [{ key: { OrgUID: 1, IsDeleted: 1, IsActive: 1 } }],
  },
  {
    dbName: "Organisation",
    tableName: "DepartmentTbl",
    indexes: [{ key: { OrgUID: 1, IsDeleted: 1, IsActive: 1 } }],
  },
  {
    dbName: "Organisation",
    tableName: "DesignationTbl",
    indexes: [{ key: { OrgUID: 1, IsDeleted: 1, IsActive: 1 } }],
  },
  {
    dbName: "Organisation",
    tableName: "HolidayTbl",
    indexes: [{ key: { OrgUID: 1, IsDeleted: 1, HolidayDate: 1 } }],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const tableFilter = args.get("table");
  const targets = PHASE2_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);
  if (targets.length === 0) throw new Error(`No matching table for table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 2 (Organisation 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification("Phase 2 — Organisation (8 tables)", report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 2 migration failed:", err);
    process.exit(1);
  });
}
