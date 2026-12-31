/**
 * Phase 7 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for Transaction (33) + Accounting (16) = 49 tables.
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase7-transaction-accounting.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase7-transaction-accounting.ts
 *   npx ts-node --transpile-only tools/migrate/phase7-transaction-accounting.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase7-transaction-accounting.ts --db=Transaction
 *   npx ts-node --transpile-only tools/migrate/phase7-transaction-accounting.ts --table=TransactionsTbl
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

export const PHASE7_TABLES: TableMirrorConfig[] = [

  // ── Transaction (33 tables) ───────────────────────────────────────────────
  {
    dbName: "Transaction",
    tableName: "TransactionsTbl",
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, PartyUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, BranchUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, TransDate: -1 } },
      { key: { OrgUID: 1, UniqueNumber: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransDetailTbl",
    indexes: [
      { key: { TransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransProductsTbl",
    indexes: [
      { key: { TransUID: 1 } },
      { key: { ProductUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransProductBOMTbl",
    indexes: [
      { key: { TransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransAttachmentsTbl",
    indexes: [
      { key: { TransUID: 1 } },
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransCreditNoteTbl",
    indexes: [
      { key: { OrgUID: 1, CustomerUID: 1 } },
      { key: { OrigTransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransDebitNoteTbl",
    indexes: [
      { key: { OrgUID: 1, VendorUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransConversionTbl",
    indexes: [
      { key: { FromTransUID: 1 } },
      { key: { ToTransUID: 1 } },
      { key: { OrgUID: 1, ModuleUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransHistoryTbl",
    indexes: [
      { key: { TransUID: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "TransactionChargesTbl",
    indexes: [
      { key: { TransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PaymentsTbl",
    indexes: [
      { key: { OrgUID: 1, PartyUID: 1, PartyType: 1 } },
      { key: { OrgUID: 1, TransUID: 1 } },
      /* correlated subquery in transactions.repository.ts uses TransUID without OrgUID */
      { key: { TransUID: 1 } },
      { key: { OrgUID: 1, ModuleUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PaymentAttachmentsTbl",
    indexes: [
      { key: { PaymentUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "ExpensesTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "ExpenseItemsTbl",
    indexes: [
      { key: { ExpenseUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "ExpenseCategoryTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "ExpenseIncomeAttachmentsTbl",
    indexes: [
      { key: { OrgUID: 1, EntityUID: 1, EntityType: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "IndirectIncomeTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "IndirectIncomeCategoryTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "FundTransfersTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "OnlinePaymentLogTbl",
    indexes: [
      { key: { OrgUID: 1, TransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "AccountLedgerTbl",
    indexes: [
      { key: { OrgUID: 1, ModuleUID: 1 } },
      { key: { OrgUID: 1, PartyUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "AttendanceTbl",
    indexes: [
      { key: { OrgUID: 1, UserUID: 1, AttendanceDate: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PayrollTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PayrollLineTbl",
    indexes: [
      { key: { PayrollUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "SalaryAdvanceTbl",
    indexes: [
      { key: { OrgUID: 1, UserUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "ProductSerialsTbl",
    indexes: [
      { key: { TransUID: 1 } },
      { key: { OrgUID: 1, ProductUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PackingListTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "PackingListItemsTbl",
    indexes: [
      { key: { PackingListUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "DCReturnItemsTbl",
    indexes: [
      { key: { TransUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "RentalMasterTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "RentalItemsTbl",
    indexes: [
      { key: { RentalUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "RentalPaymentsTbl",
    indexes: [
      { key: { RentalUID: 1 } },
    ],
  },
  {
    dbName: "Transaction",
    tableName: "RentalReturnsTbl",
    indexes: [
      { key: { RentalUID: 1 } },
    ],
  },

  // ── Accounting (16 tables) ────────────────────────────────────────────────
  {
    dbName: "Accounting",
    tableName: "AccountGroupTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "AccountingPeriodTbl",
    indexes: [
      { key: { OrgUID: 1, StartDate: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "Budgets",
    /* accounting.repository.ts onConflict(["OrgUID","LedgerUID","FinancialYear","Month"]) */
    indexes: [
      { key: { OrgUID: 1, LedgerUID: 1, FinancialYear: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "ChartOfAccounts",
    /* column is LedgerCode, not AccountCode */
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, LedgerCode: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "CostCenterTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "EntityLedgerMap",
    indexes: [
      { key: { OrgUID: 1, EntityType: 1, EntityUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "GeneralJournal",
    /* IsPosted is never filtered in accounting.repository.ts; hot path is WHERE OrgUID+IsDeleted ORDER BY JournalDate */
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, JournalDate: -1 } },
      { key: { OrgUID: 1, JournalDate: -1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "JournalEntries",
    /* column is LedgerUID, not AccountUID */
    indexes: [
      { key: { JournalUID: 1 } },
      { key: { OrgUID: 1, LedgerUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "LedgerAuditTrail",
    /* column is LedgerUID, not AccountUID */
    indexes: [
      { key: { OrgUID: 1, LedgerUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "LedgerBalances",
    /* column is LedgerUID, not AccountUID */
    indexes: [
      { key: { OrgUID: 1, LedgerUID: 1 } },
      { key: { OrgUID: 1, PeriodUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "LedgerPeriodSnapshot",
    indexes: [
      { key: { OrgUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "LedgerYearOpening",
    /* column is LedgerUID, not AccountUID */
    indexes: [
      { key: { OrgUID: 1, LedgerUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "PeriodLock",
    /* one row per org: onConflict(["OrgUID"]) in accounting.repository.ts */
    indexes: [
      { key: { OrgUID: 1 }, options: { unique: true } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "RecurringJournals",
    indexes: [
      { key: { OrgUID: 1, IsActive: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "RecurringJournalLines",
    /* accounting.repository.ts uses WHERE RecurUID = ? (not RecurringJournalUID) */
    indexes: [
      { key: { RecurUID: 1 } },
    ],
  },
  {
    dbName: "Accounting",
    tableName: "VoucherTypeTbl",
    indexes: [
      { key: { OrgUID: 1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");
  const targets = PHASE7_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching table for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 7 (Transaction+Accounting 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification(`Phase 7 — Transaction+Accounting (${targets.length} tables)`, report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 7 migration failed:", err);
    process.exit(1);
  });
}
