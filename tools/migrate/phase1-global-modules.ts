/**
 * Phase 1 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for:
 *   - Global (all 16 tables, including ALL columns + `translations` per Option B)
 *   - Modules (all 8 tables)
 *   - Organisation (4 reference type tables; main org/branch tables migrate in Phase 2)
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts
 *   npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --db=Global --table=CitiesTbl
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

export const PHASE1_TABLES: TableMirrorConfig[] = [
  // ── Global (16 tables) ──────────────────────────────────────────────────────
  { dbName: "Global", tableName: "DiscountTypeTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "GroupTypesTbl", indexes: [{ key: { Module: 1, IsActive: 1, SortOrder: 1 } }] },
  { dbName: "Global", tableName: "PaymentTypesTbl", indexes: [{ key: { Code: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "PrimaryUnitTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }, { key: { ShortName: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "ProductTaxTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "ProductTypeTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "SalutationTbl", indexes: [{ key: { IsActive: 1, IsDeleted: 1, Sorting: 1 } }] },
  { dbName: "Global", tableName: "StorageTypeTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "TaxDetailsTbl", indexes: [{ key: { Percentage: 1 }, options: { unique: true } }, { key: { TaxName: 1 }, options: { unique: true } }] },
  { dbName: "Global", tableName: "TdsSectionTbl", indexes: [{ key: { SectionCode: 1 } }] },
  { dbName: "Global", tableName: "TimezoneTbl", indexes: [{ key: { CountryCode: 1, Timezone: 1 } }] },
  { dbName: "Global", tableName: "RegionsTbl", indexes: [{ key: { flag: 1, name: 1 } }] },
  { dbName: "Global", tableName: "SubRegionsTbl", indexes: [{ key: { region_id: 1, flag: 1, name: 1 } }] },
  { dbName: "Global", tableName: "CountriesTbl", indexes: [{ key: { iso2: 1 } }, { key: { flag: 1, name: 1 } }, { key: { region_id: 1 } }, { key: { subregion_id: 1 } }] },
  { dbName: "Global", tableName: "StatesTbl", indexes: [{ key: { country_code: 1, flag: 1, name: 1 } }, { key: { country_id: 1 } }, { key: { iso2: 1 } }], batchSize: 1500 },
  { dbName: "Global", tableName: "CitiesTbl", indexes: [{ key: { country_code: 1, state_code: 1, flag: 1, name: 1 } }, { key: { state_id: 1 } }, { key: { country_id: 1 } }], batchSize: 2500 },

  // ── Modules (8 tables) ──────────────────────────────────────────────────────
  { dbName: "Modules", tableName: "AttachmentSlotConfigTbl", pkColumn: "SlotKey" },
  { dbName: "Modules", tableName: "ModuleTbl", indexes: [{ key: { Name: 1 }, options: { unique: true } }, { key: { IsActive: 1, IsDeleted: 1, Sorting: 1 } }, { key: { ParentModuleUID: 1 } }] },
  { dbName: "Modules", tableName: "SectorMainMenusTbl", indexes: [{ key: { SectorUID: 1, IsActive: 1, IsDeleted: 1, Sorting: 1 } }] },
  { dbName: "Modules", tableName: "SectorSubMenusTbl", indexes: [{ key: { SectorUID: 1, SectorMainMenuUID: 1, Sorting: 1 } }] },
  { dbName: "Modules", tableName: "MainMenusTbl", indexes: [{ key: { OrgUID: 1, IsActive: 1, IsDeleted: 1, Sorting: 1 } }] },
  { dbName: "Modules", tableName: "SubMenusTbl", indexes: [{ key: { OrgUID: 1, MainMenuUID: 1, Sorting: 1 } }, { key: { ModuleUID: 1 } }] },
  { dbName: "Modules", tableName: "SectorModuleActionsTbl", indexes: [{ key: { OrgUID: 1, ModuleUID: 1, ActionCode: 1 }, options: { unique: true } }] },
  { dbName: "Modules", tableName: "SectorTabsTbl", indexes: [{ key: { OrgUID: 1, ModuleUID: 1 }, options: { unique: true } }] },

  // ── Organisation reference types (4 tables) ─────────────────────────────────
  { dbName: "Organisation", tableName: "BranchTypesTbl", indexes: [{ key: { Code: 1 }, options: { unique: true } }, { key: { IsActive: 1, IsDeleted: 1, SortOrder: 1 } }] },
  { dbName: "Organisation", tableName: "OrgBusinessRegTypeTbl", indexes: [{ key: { IsActive: 1, IsDeleted: 1 } }] },
  { dbName: "Organisation", tableName: "OrgBusinessTypeTbl", indexes: [{ key: { IsActive: 1, IsDeleted: 1 } }] },
  { dbName: "Organisation", tableName: "OrgIndustryTypeTbl", indexes: [{ key: { IsActive: 1, IsDeleted: 1 } }] },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");

  const targets = PHASE1_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) {
    throw new Error(`No matching tables for db=${dbFilter ?? "*"}, table=${tableFilter ?? "*"}`);
  }

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 1 (1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification("Phase 1 — 1:1 Mirror (Global, Modules, Organisation types)", report);
      const mismatches = report.filter((r) => r.status !== "MATCH");
      if (mismatches.length > 0) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 1 migration failed:", err);
    process.exit(1);
  });
}
