/**
 * Phase 4 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for all 15 `Users` tables:
 *   - UserTbl
 *   - PasswordHistoryTbl
 *   - LoginAttemptLogTbl
 *   - PasswordResetTbl
 *   - UserBranchAccessTbl
 *   - UserPreferencesTbl
 *   - UserSignaturesTbl
 *   - SubscriptionNotificationTbl
 *   - UserAddressTbl
 *   - UserAttachmentTbl
 *   - UserEmergencyContactTbl
 *   - UserEducationTbl
 *   - UserExperienceTbl
 *   - UserBankDetailsTbl
 *   - UserExpenseTbl
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase4-users.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase4-users.ts
 *   npx ts-node --transpile-only tools/migrate/phase4-users.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase4-users.ts --table=UserTbl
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

export const PHASE4_TABLES: TableMirrorConfig[] = [
  {
    dbName: "Users",
    tableName: "UserTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, RoleUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, IsDeleted: 1, HasLoginAccess: 1 } },
      { key: { EmailAddress: 1 }, options: { unique: true, partialFilterExpression: { EmailAddress: { $type: "string", $gt: "" } } } },
      { key: { MobileNumber: 1 }, options: { partialFilterExpression: { MobileNumber: { $type: "string", $gt: "" } } } },
    ],
  },
  {
    dbName: "Users",
    tableName: "PasswordHistoryTbl",
    indexes: [
      { key: { UserUID: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "LoginAttemptLogTbl",
    indexes: [
      { key: { IpAddress: 1, CreatedOn: 1 } },
      { key: { UserUID: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "PasswordResetTbl",
    indexes: [
      { key: { UserUID: 1 } },
      { key: { Token: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserBranchAccessTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsActive: 1 } },
      { key: { BranchUID: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserPreferencesTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserSignaturesTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
      { key: { IsDefault: 1 }, options: { partialFilterExpression: { IsDefault: true } } },
    ],
  },
  {
    dbName: "Users",
    tableName: "SubscriptionNotificationTbl",
    /* subscription.repository.ts: WHERE UserUID = ? AND NotificationType = ? AND SentOn >= ? (wasNotificationSentToday) */
    indexes: [
      { key: { UserUID: 1, NotificationType: 1, SentOn: -1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserAddressTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserAttachmentTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserEmergencyContactTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserEducationTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserExperienceTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserBankDetailsTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Users",
    tableName: "UserExpenseTbl",
    indexes: [
      { key: { UserUID: 1, OrgUID: 1, IsDeleted: 1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const tableFilter = args.get("table");
  const targets = PHASE4_TABLES.filter((t) => !tableFilter || t.tableName === tableFilter);
  if (targets.length === 0) throw new Error(`No matching table for table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 4 (Users 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification("Phase 4 — Users (15 tables)", report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 4 migration failed:", err);
    process.exit(1);
  });
}
