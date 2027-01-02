import { SettingsLookupsRepository } from "../settings/settings-lookups.repository";
import { Injectable } from "@nestjs/common";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { CiValidationError } from "../../core/response/ci-response";
import { postInt } from "../../core/utils/form-values";
import { resolveCdnUrl, toInt } from "../../common/utils/php-compat";
import { CreditSettingsService } from "../../libraries/credit-settings/credit-settings.service";
import { VendorListDto, VendorSearchListDto } from "./dto/vendor-list.dto";
import { Row, VendorsRepository } from "./vendors.repository";

// Image (a stored path) as a full CDN URL
const withImageUrl = (row: Row): Row => (row.Image ? { ...row, Image: resolveCdnUrl(row.Image) } : row);

// Business rules of CI3's Vendors controller (reads); data access goes through VendorsRepository.
@Injectable()
export class VendorsService {
  constructor(
    private readonly vendors: VendorsRepository,
    private readonly orgSettings: OrgSettingsService,
    private readonly creditSettings: CreditSettingsService,
    private readonly lookups: SettingsLookupsRepository,
  ) {}

  // getFormLookups — everything the vendor form needs on open, in one round trip
  async getFormLookups(orgUID: number) {
    const [salutations, next] = await Promise.all([
      this.lookups.salutations(),
      // A missing number must not block the dropdown; the field just stays empty
      this.getNextNumber(orgUID).catch(() => ({ VendorNumber: "" })),
    ]);
    return { Salutations: salutations, VendorNumber: next.VendorNumber };
  }

  // getVendorsPageDetails — one page of the vendor list; the CI3 JS builds the rows and pagination.
  async getPage(orgUID: number, pageNo: number, dto: VendorListDto) {
    const rowLimit = await this.orgSettings.resolveRowLimit(orgUID, dto.RowLimit);
    const page = Math.max(1, pageNo);
    const result = await this.vendors.listPaginated(orgUID, page, rowLimit, dto.Filter ?? {});
    return { Data: result.rows.map(withImageUrl), TotalCount: result.totalCount, PageNo: page, RowLimit: rowLimit };
  }

  /**
   * getVendorSearchList — vendor picker of the purchase forms, sorted like the list (CI3 read the Upstash
   * map first and fell back to this query; the result has the same shape either way).
   */
  async searchWithBalance(dto: VendorSearchListDto) {
    const search = (dto.Search ?? "").trim().toLowerCase();
    const result = await this.vendors.listPaginated(dto.orgId, dto.PageNo, dto.RowLimit, search ? { SearchAllData: search } : {});
    const addresses = await this.vendors.findBillingAddresses(result.rows.map((row) => toInt(row.VendorUID)));
    const billingOf = new Map<number, Row>();
    for (const address of addresses) if (!billingOf.has(toInt(address.VendorUID))) billingOf.set(toInt(address.VendorUID), address);

    const Vendors = result.rows.map((row) => {
      const vendor: Record<string, unknown> = {
        VendorUID: row.VendorUID,
        Name: row.Name,
        Area: row.Area ?? "",
        MobileNumber: row.MobileNumber ?? "",
        Balance: row.ClosingBalance ?? 0,
        BalanceType: row.ClosingBalanceType ?? "Credit",
      };
      const billing = billingOf.get(toInt(row.VendorUID));
      if (billing) {
        vendor.address = {
          Line1: billing.Line1 ?? "",
          Line2: billing.Line2 ?? "",
          City: billing.CityText ?? "",
          State: billing.StateText ?? "",
          Pincode: billing.Pincode ?? "",
        };
      }
      return vendor;
    });
    return { Vendors, TotalCount: result.totalCount };
  }

  // getVendorForModal — vendor with bank details, billing/shipping address and attachments.
  async getDetail(orgUID: number, vendorUID: number) {
    if (!Number.isInteger(vendorUID) || vendorUID <= 0) throw new CiValidationError("Invalid vendor ID.");
    const [vendor, attachments, bankDetails, addresses] = await Promise.all([
      this.vendors.findDetail(orgUID, vendorUID),
      this.vendors.findAttachments(orgUID, vendorUID),
      this.vendors.findBankDetails(vendorUID),
      this.vendors.findAddresses(vendorUID),
    ]);
    if (!vendor) throw new CiValidationError("Vendor not found.");
    return {
      Data: withImageUrl(vendor),
      BankDetails: bankDetails,
      BillingAddr: addresses.find((address) => address.AddressType === "Billing") ?? null,
      ShippingAddr: addresses.find((address) => address.AddressType === "Shipping") ?? null,
      Attachments: attachments,
    };
  }

  // getNextVendorNumber — number to pre-fill on the "new vendor" form.
  async getNextNumber(orgUID: number) {
    const org = await this.orgSettings.get(orgUID);
    return { VendorNumber: await this.creditSettings.getVendorNextNumber(org) };
  }
}
