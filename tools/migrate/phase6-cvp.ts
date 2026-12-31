/**
 * Phase 6 Migration — Exact 1:1 MySQL → MongoDB Atlas mirror for Customers (10), Vendors (9), Products (24) = 43 tables.
 *
 * Usage:
 *   npx ts-node --transpile-only tools/migrate/phase6-cvp.ts --dry-run
 *   npx ts-node --transpile-only tools/migrate/phase6-cvp.ts
 *   npx ts-node --transpile-only tools/migrate/phase6-cvp.ts --verify-only
 *   npx ts-node --transpile-only tools/migrate/phase6-cvp.ts --db=Customers
 *   npx ts-node --transpile-only tools/migrate/phase6-cvp.ts --table=CustomerTbl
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

export const PHASE6_TABLES: TableMirrorConfig[] = [

  // ── Customers (10 tables) ──────────────────────────────────────────────────
  {
    dbName: "Customers",
    tableName: "CustomerTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, CustomerTypeUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, GroupUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, MobileNumber: 1 }, options: { partialFilterExpression: { MobileNumber: { $type: "string", $gt: "" } } } },
      { key: { OrgUID: 1, EmailAddress: 1 }, options: { partialFilterExpression: { EmailAddress: { $type: "string", $gt: "" } } } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustomerTypeTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustomerGroupTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustGroupMemberTbl",
    indexes: [
      { key: { GroupUID: 1 } },
      { key: { CustomerUID: 1 } },
      { key: { OrgUID: 1, CustomerUID: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustAddressTbl",
    indexes: [
      { key: { CustomerUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, CustomerUID: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustBankDetailsTbl",
    indexes: [
      { key: { CustomerUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustOpeningBalanceTbl",
    indexes: [
      { key: { OrgUID: 1, CustomerUID: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustYearOpeningBalanceTbl",
    indexes: [
      { key: { OrgUID: 1, CustomerUID: 1, FYYear: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustomerAttachmentsTbl",
    indexes: [
      { key: { OrgUID: 1, CustomerUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Customers",
    tableName: "CustomerNotesTbl",
    indexes: [
      { key: { OrgUID: 1, CustomerUID: 1, IsDeleted: 1 } },
    ],
  },

  // ── Vendors (9 tables) ────────────────────────────────────────────────────
  {
    dbName: "Vendors",
    tableName: "VendorTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, GroupUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, MobileNumber: 1 }, options: { partialFilterExpression: { MobileNumber: { $type: "string", $gt: "" } } } },
      { key: { OrgUID: 1, EmailAddress: 1 }, options: { partialFilterExpression: { EmailAddress: { $type: "string", $gt: "" } } } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendorGroupTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendAddressTbl",
    indexes: [
      { key: { VendorUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendBankDetailsTbl",
    indexes: [
      { key: { VendorUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendOpeningBalanceTbl",
    indexes: [
      { key: { OrgUID: 1, VendorUID: 1 } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendYearOpeningBalanceTbl",
    indexes: [
      { key: { OrgUID: 1, VendorUID: 1, FYYear: 1 } },
    ],
  },
  {
    dbName: "Vendors",
    tableName: "VendorAttachmentsTbl",
    indexes: [
      { key: { OrgUID: 1, VendorUID: 1, IsDeleted: 1 } },
    ],
  },
  // ── Products (24 tables) ──────────────────────────────────────────────────
  {
    dbName: "Products",
    tableName: "ProductTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, CategoryUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, BrandUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, Barcode: 1 }, options: { partialFilterExpression: { Barcode: { $type: "string", $gt: "" } } } },
    ],
  },
  {
    dbName: "Products",
    tableName: "CategoryTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "BrandTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "SizeTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductVariantTbl",
    indexes: [
      { key: { ProductUID: 1 } },
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductStockTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1 } },
      { key: { OrgUID: 1, BranchUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductVariantStockTbl",
    indexes: [
      { key: { OrgUID: 1, VariantUID: 1 } },
      { key: { OrgUID: 1, ProductUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "StockLedgerTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1, CreatedOn: -1 } },
      { key: { OrgUID: 1, BranchUID: 1, ProductUID: 1 } },
      { key: { TransUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "StockAdjustmentTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductBOMTbl",
    indexes: [
      { key: { ProductUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductRentalConfigTbl",
    indexes: [
      { key: { ProductUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "StorageTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "BarcodeConfigTbl",
    indexes: [
      { key: { OrgUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PriceListTbl",
    indexes: [
      { key: { OrgUID: 1, Status: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PriceListRuleTbl",
    indexes: [
      { key: { PriceListUID: 1 } },
      { key: { OrgUID: 1, ProductUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PriceListDiscountTbl",
    indexes: [
      { key: { PriceListUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PriceListAssignmentTbl",
    indexes: [
      { key: { PriceListUID: 1 } },
      { key: { OrgUID: 1, CustomerUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PurchasePriceListTbl",
    indexes: [
      { key: { OrgUID: 1, IsDeleted: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PurchasePriceLogTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1, CreatedOn: -1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductBrandStockTbl",
    indexes: [
      { key: { OrgUID: 1, BrandUID: 1 } },
      { key: { OrgUID: 1, ProductUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "EntityAttachmentsTbl",
    indexes: [
      { key: { OrgUID: 1, EntityType: 1, EntityUID: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductBatchTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, BatchNo: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "ProductSerialTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1, IsDeleted: 1 } },
      { key: { OrgUID: 1, SerialNo: 1 } },
    ],
  },
  {
    dbName: "Products",
    tableName: "PurchasePriceLogSnapshotTbl",
    indexes: [
      { key: { OrgUID: 1, ProductUID: 1 } },
      { key: { OrgUID: 1, CreatedOn: -1 } },
    ],
  },
];

async function main(): Promise<void> {
  const args = parseArgs();
  const dbFilter = args.get("db");
  const tableFilter = args.get("table");
  const targets = PHASE6_TABLES.filter(
    (t) => (!dbFilter || t.dbName === dbFilter) && (!tableFilter || t.tableName === tableFilter)
  );
  if (targets.length === 0) throw new Error(`No matching table for db=${dbFilter} table=${tableFilter}`);

  const ctx = await openMigrationContext(args.dryRun);
  console.log(
    `Phase 6 (Customers+Vendors+Products 1:1 mirror) started: ${targets.length} table(s), dryRun=${args.dryRun}, verifyOnly=${args.verifyOnly}\n`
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
      printVerification(`Phase 6 — Customers+Vendors+Products (${targets.length} tables)`, report);
      if (report.some((r) => r.status !== "MATCH")) process.exitCode = 1;
    }
  } finally {
    await closeMigrationContext(ctx);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Phase 6 migration failed:", err);
    process.exit(1);
  });
}
