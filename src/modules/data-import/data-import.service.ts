import { Injectable } from "@nestjs/common";
import { CustomerBulkImportDto, CustomerImportRowDto } from "../customers/dto/customer-import.dto";
import { CustomerWriteService } from "../customers/customer-write.service";
import { VendorWriteService } from "../vendors/vendor-write.service";
import { ProductWriteService } from "../products/product-write.service";
import { WriteContext } from "../../core/request/write-context";
import { DataImportRepository } from "./data-import.repository";

export interface ParsedUpload {
  headers: string[];
  preview: string[][];
  rows: string[][];
  totalRows: number;
}

export interface ImportError {
  row: number;
  field: string;
  message: string;
}

export interface BulkResult {
  success: number;
  skipped: number;
  errors: number;
  errorDetails: { row: number; message: string }[];
}

const REQUIRED_FIELDS: Record<string, string[]> = {
  customers: ["CustomerName"],
  vendors:   ["VendorName"],
  products:  ["ProductName"],
};

/** Minimal in-memory CSV parser — handles quoted fields with embedded commas and newlines. */
export function parseCsvBuffer(buffer: Buffer): string[][] {
  const text = buffer.toString("utf-8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\n") {
        row.push(field.trim());
        if (row.some((f) => f !== "")) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

/** Apply column mapping to raw string[][] rows, returning mapped objects. */
export function applyMapping(
  rows: string[][],
  headers: string[],
  mapping: Record<string, string>
): Record<string, string>[] {
  return rows.map((raw) => {
    const mapped: Record<string, string> = {};
    headers.forEach((header, i) => {
      const field = mapping[header];
      if (field && field !== "skip" && field !== "") {
        mapped[field] = (raw[i] ?? "").trim();
      }
    });
    return mapped;
  });
}

/** Validate mapped rows against module rules; returns per-row errors. */
export function validateMappedRows(mapped: Record<string, string>[], module: string): ImportError[] {
  const required = REQUIRED_FIELDS[module] ?? [];
  const errors: ImportError[] = [];

  mapped.forEach((row, i) => {
    const rowNum = i + 2; // row 1 = header

    for (const field of required) {
      if (!row[field]) {
        errors.push({ row: rowNum, field, message: `${field} is required.` });
      }
    }

    if (module === "customers" || module === "vendors") {
      if (row["Mobile"] && !/^\d{7,15}$/.test(row["Mobile"])) {
        errors.push({ row: rowNum, field: "Mobile", message: "Mobile must be 7–15 digits." });
      }
      if (row["Email"] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row["Email"])) {
        errors.push({ row: rowNum, field: "Email", message: "Invalid email address." });
      }
      if (row["OpeningBalance"] && isNaN(Number(row["OpeningBalance"]))) {
        errors.push({ row: rowNum, field: "OpeningBalance", message: "Opening balance must be a number." });
      }
    }

    if (module === "products") {
      for (const numField of ["PurchasePrice", "SellingPrice", "TaxRate", "OpeningStock"]) {
        if (row[numField] && isNaN(Number(row[numField]))) {
          errors.push({ row: rowNum, field: numField, message: `${numField} must be a number.` });
        }
      }
    }
  });

  return errors;
}

@Injectable()
export class DataImportService {
  constructor(
    private readonly repo: DataImportRepository,
    private readonly customerWrite: CustomerWriteService,
    private readonly vendorWrite: VendorWriteService,
    private readonly productWrite: ProductWriteService,
  ) {}

  /** Parse a CSV buffer into headers + preview + all rows. */
  parseUpload(buffer: Buffer): ParsedUpload {
    const all  = parseCsvBuffer(buffer);
    if (all.length === 0) return { headers: [], preview: [], rows: [], totalRows: 0 };

    const headers = all[0];
    const rows    = all.slice(1);
    const preview = rows.slice(0, 5);
    return { headers, preview, rows, totalRows: rows.length };
  }

  /** Validate mapping + return per-row errors. */
  validate(rows: string[][], headers: string[], mapping: Record<string, string>, module: string): ImportError[] {
    const mapped = applyMapping(rows, headers, mapping);
    return validateMappedRows(mapped, module);
  }

  /** Run import and persist the job record. Returns counts. */
  async process(
    rows: string[][],
    headers: string[],
    mapping: Record<string, string>,
    module: string,
    fileName: string,
    dupAction: string,
    ctx: WriteContext
  ): Promise<BulkResult> {
    const mapped = applyMapping(rows, headers, mapping);

    const importJobUID = await this.repo.createJob({
      OrgUID:          ctx.orgUID,
      UserUID:         ctx.userUID,
      Module:          module,
      FileName:        fileName,
      FilePath:        "",
      TotalRows:       rows.length,
      DuplicateAction: dupAction,
      Status:          "processing",
    });

    let result: BulkResult;

    if (module === "customers") {
      const dto: CustomerBulkImportDto = {
        orgId: ctx.orgUID,
        userId: ctx.userUID,
        branchId: ctx.branchUID ?? 0,
        importJobUID,
        rows: mapped.map((r) => ({
          CustomerName: r["CustomerName"] ?? "",
          Mobile: r["Mobile"],
          Email: r["Email"],
          GSTIN: r["GSTIN"],
          CustomerType: r["CustomerType"],
          BillingAddress: r["BillingAddress"],
          City: r["City"],
          State: r["State"],
          Pincode: r["Pincode"],
          OpeningBalance: r["OpeningBalance"],
          OpeningBalanceType: r["OpeningBalanceType"],
        } as CustomerImportRowDto)),
        duplicateAction: dupAction,
      };
      result = await this.customerWrite.bulkImport(dto, ctx);
    } else if (module === "vendors") {
      result = await this._importVendors(mapped, ctx, dupAction, importJobUID);
    } else if (module === "products") {
      result = await this._importProducts(mapped, ctx, dupAction, importJobUID);
    } else {
      result = { success: 0, skipped: 0, errors: mapped.length, errorDetails: mapped.map((_, i) => ({ row: i + 2, message: "Unknown module." })) };
    }

    await this.repo.updateJob(importJobUID, {
      SuccessCount: result.success,
      SkippedCount: result.skipped,
      ErrorCount:   result.errors,
      ErrorDetails: result.errorDetails.length ? JSON.stringify(result.errorDetails) : undefined,
      Status:       "completed",
      CompletedOn:  new Date().toISOString().slice(0, 19).replace("T", " "),
    });

    return result;
  }

  async getHistory(orgUID: number) {
    return this.repo.getHistory(orgUID);
  }

  // ── Vendor bulk import ──────────────────────────────────────────────────────

  private async _importVendors(mapped: Record<string, string>[], ctx: WriteContext, dupAction: string, importJobUID: number): Promise<BulkResult> {
    let success = 0;
    let skipped = 0;
    const errorDetails: { row: number; message: string }[] = [];

    for (let i = 0; i < mapped.length; i++) {
      const raw = mapped[i];
      try {
        if (dupAction === "skip") {
          const exists = await this.repo.vendorExists(ctx.orgUID, raw["VendorName"] ?? "", raw["Mobile"] ?? "");
          if (exists) { skipped++; continue; }
        }

        await this.vendorWrite.create(
          {
            orgId:              ctx.orgUID,
            userId:             ctx.userUID,
            Name:               raw["VendorName"] ?? "",
            MobileNumber:       raw["Mobile"] ?? "",
            EmailAddress:       raw["Email"] ?? "",
            GSTIN:              raw["GSTIN"] ?? "",
            BillAddrLine1:      raw["BillingAddress"] ?? "",
            BillAddrCityText:   raw["City"] ?? "",
            BillAddrStateText:  raw["State"] ?? "",
            BillAddrPincode:    raw["Pincode"] ?? "",
            DebitCreditAmount:  raw["OpeningBalance"] || "0",
            DebitCreditCheck:   raw["OpeningBalanceType"] === "Credit" ? "Credit" : "Debit",
            CountryCode:        "+91",
            CountryISO2:        "IN",
            IsImport:           1,
            ImportJobUID:       importJobUID,
          } as never,
          ctx,
          []
        );
        success++;
      } catch (err: unknown) {
        errorDetails.push({ row: i + 2, message: err instanceof Error ? err.message : "Unknown error" });
      }
    }

    return { success, skipped, errors: errorDetails.length, errorDetails };
  }

  // ── Product bulk import ─────────────────────────────────────────────────────

  private async _importProducts(mapped: Record<string, string>[], ctx: WriteContext, dupAction: string, importJobUID: number): Promise<BulkResult> {
    let success = 0;
    let skipped = 0;
    const errorDetails: { row: number; message: string }[] = [];

    for (let i = 0; i < mapped.length; i++) {
      const raw = mapped[i];
      try {
        if (dupAction === "skip") {
          const exists = await this.repo.productExists(ctx.orgUID, raw["ProductName"] ?? "");
          if (exists) { skipped++; continue; }
        }

        const categoryUID = raw["Category"] ? await this.repo.findCategoryByName(ctx.orgUID, raw["Category"]) : null;
        const unitUID     = raw["Unit"]     ? await this.repo.findUnitByName(raw["Unit"])                     : null;
        const taxUID      = raw["TaxRate"]  ? await this.repo.findTaxByPercentage(raw["TaxRate"])             : null;

        await this.productWrite.create(
          {
            orgId:           ctx.orgUID,
            userId:          ctx.userUID,
            ItemName:           raw["ProductName"] ?? "",
            SKU:                raw["SKU"] ?? "",
            HSNCode:            raw["HSNCode"] ?? "",
            PurchasePrice:      raw["PurchasePrice"] || "0",
            SellingPrice:       raw["SellingPrice"] || "0",
            OpeningQuantity:    raw["OpeningStock"] || "0",
            ProductType:        "Product",
            SellingTaxOption:   "1",
            PurchaseTaxOption:  "1",
            IsImport:           1,
            ImportJobUID:       importJobUID,
            ...(categoryUID ? { Category: String(categoryUID) } : {}),
            ...(unitUID     ? { PrimaryUnit: String(unitUID) }  : {}),
            ...(taxUID      ? { TaxPercentage: String(taxUID) } : {}),
          } as never,
          ctx,
          []
        );
        success++;
      } catch (err: unknown) {
        errorDetails.push({ row: i + 2, message: err instanceof Error ? err.message : "Unknown error" });
      }
    }

    return { success, skipped, errors: errorDetails.length, errorDetails };
  }
}
