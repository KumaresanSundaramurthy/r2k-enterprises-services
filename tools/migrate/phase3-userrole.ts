/**
 * Phase 3 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for all 5 `UserRole` tables:
 *   - RolesTbl
 *   - RoleMainMenusTbl
 *   - RoleSubMenusTbl
 *   - RoleTabsTbl
 *   - RoleModuleActionsTbl
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase3-userrole.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase3-userrole.ts
 *   npx ts-node --transpile-only tools/migrate/phase3-userrole.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase3-userrole.ts --table=RolesTbl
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

export const PHASE3_TABLES: TableMirrorConfig[] = [
  {
    dbName: "UserRole",
    tableName: "RolesTbl",
    indexes: [
      { key: { OrgUID: 1, Name: 1 } },
      { key: { OrgUID: 1, IsDeleted: 1, IsGlobal: 1 } },
      { key: { IsGlobal: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "UserRole",
    tableName: "RoleMainMenusTbl",
    indexes: [
      { key: { RoleUID: 1, OrgUID: 1, IsActive: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, RoleUID: 1 } },
      { key: { MainMenuUID: 1 } },
    ],
  },
  {
    dbName: "UserRole",
    tableName: "RoleSubMenusTbl",
    indexes: [
      { key: { RoleUID: 1, OrgUID: 1, IsActive: 1, IsDeleted: 1 } },
      { key: { RoleMainMenuUID: 1 } },
      { key: { SubMenuUID: 1 } },
    ],
  },
  {
    dbName: "UserRole",
    tableName: "RoleTabsTbl",
    indexes: [
      { key: { RoleUID: 1, ModuleUID: 1 }, options: { unique: true } },
      { key: { OrgUID: 1, RoleUID: 1 } },
      { key: { ModuleUID: 1 } },
    ],
  },
  {
    dbName: "UserRole",
    tableName: "RoleModuleActionsTbl",
    indexes: [
      /* Hot path: getRoleModuleActionsMap + Upstash cache warm-up keyed by RoleUID */
      { key: { OrgUID: 1, RoleUID: 1 } },
      { key: { RoleUID: 1, OrgModuleActionUID: 1 }, options: { unique: true } },
      { key: { OrgModuleActionUID: 1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const tableFilter = args.get("table");
  const targets = PHASE3_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);
  if (targets.length === 0) throw new Error(`No matching table for table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 3 (UserRole 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification("Phase 3 — UserRole (5 tables)", report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 3 migration failed:", err);
    process.exit(1);
  });
}
