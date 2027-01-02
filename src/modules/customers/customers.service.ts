import { SettingsLookupsRepository } from "../settings/settings-lookups.repository";
import { CustomerGroupsRepository } from "./customer-groups.repository";
import { Injectable } from "@nestjs/common";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { CiValidationError } from "../../core/response/ci-response";
import { CreditSettingsService } from "../../libraries/credit-settings/credit-settings.service";
import { currentFinancialYear, financialYearStartDate, monthStartDate } from "../../core/utils/financial-year";
import { AMOUNT_DECIMALS, BALANCE_FY_START_MONTH } from "../../core/constants";
import { phpRound, resolveCdnUrl } from "../../common/utils/php-compat";
import { CustomerBalanceService } from "../../libraries/customer-balance/customer-balance.service";
import { CustomerListDto, CustomerSearchListDto, SearchCustomersDto } from "./dto/customer-list.dto";
import { CustomersRepository, Row } from "./customers.repository";

// Business rules of CI3's Customers controller; data access goes through CustomersRepository.
@Injectable()
export class CustomersService {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly orgSettings: OrgSettingsService,
    private readonly creditSettings: CreditSettingsService,
    private readonly customerBalance: CustomerBalanceService,
    private readonly lookups: SettingsLookupsRepository,
    private readonly groups: CustomerGroupsRepository
  ) {}

  // getCustomersPageDetails — one page of the customer list; the CI3 JS builds the rows and pagination.
  async getPage(orgUID: number, pageNo: number, dto: CustomerListDto) {
    const rowLimit = await this.orgSettings.resolveRowLimit(orgUID, dto.RowLimit);
    const page = Math.max(1, pageNo);
    const result = await this.customers.listPaginated(orgUID, page, rowLimit, dto.Filter ?? {});
    // Image as a full CDN URL (CI3's list view prefixed it the same way)
    const rows = result.rows.map((row) => (row.Image ? { ...row, Image: resolveCdnUrl(row.Image as string) } : row));
    return { Data: rows, TotalCount: result.totalCount, PageNo: page, RowLimit: rowLimit };
  }

  // searchCustomers — Select2 typeahead: { id, text } where text is "Name (Area)".
  async searchForDropdown(dto: SearchCustomersDto) {
    const term = (dto.term ?? "").trim();
    const [matches, inOtherGroups] = await Promise.all([
      this.customers.searchByTerm(dto.orgId, term),
      this.customers.findCustomerUIDsInOtherGroups(dto.orgId, dto.groupUID),
    ]);
    const excluded = new Set(inOtherGroups);
    const Lists = matches
      .filter((customer) => !excluded.has(Number(customer.CustomerUID)))
      .map((customer) => ({
        id: customer.CustomerUID,
        text: customer.Area ? `${customer.Name} (${customer.Area})` : customer.Name,
      }));
    return { Lists };
  }

  // getCustomerSearchList — customer picker with closing balance and shipping address.
  async searchWithBalance(dto: CustomerSearchListDto) {
    const search = (dto.Search ?? "").trim();
    const result = await this.customers.listPaginated(dto.orgId, dto.PageNo, dto.RowLimit, search ? { SearchAllData: search } : {});
    const Customers = result.rows.map((row) => this.toPickerCustomer(row));
    return { Customers, TotalCount: result.totalCount, PageNo: dto.PageNo, RowLimit: dto.RowLimit };
  }

  // getCustomerForModal — customer with bank details, billing/shipping address and attachments.
  async getDetail(orgUID: number, customerUID: number) {
    if (!Number.isInteger(customerUID) || customerUID <= 0) {
      throw new CiValidationError("Invalid customer ID.");
    }
    const [customer, attachments, bankDetails, addresses] = await Promise.all([
      this.customers.findDetail(orgUID, customerUID),
      this.customers.findAttachments(orgUID, customerUID),
      this.customers.findBankDetails(customerUID),
      this.customers.findAddresses(customerUID),
    ]);
    if (!customer) {
      throw new CiValidationError("Customer not found.");
    }
    return {
      // Image as a full CDN URL, the same as the list
      Data: customer.Image ? { ...customer, Image: resolveCdnUrl(customer.Image as string) } : customer,
      BankDetails: bankDetails,
      BillingAddr: addresses.find((address) => address.AddressType === "Billing") ?? null,
      ShippingAddr: addresses.find((address) => address.AddressType === "Shipping") ?? null,
      Attachments: attachments,
    };
  }

  // getCustomerTags
  async getTags(orgUID: number) {
    return { Tags: await this.customers.findTags(orgUID) };
  }

  // getCustomerStats — header counters of the list page (CI3 index() rendered these server-side).
  async getStats(orgUID: number) {
    const org = await this.orgSettings.get(orgUID);
    const stats = await this.customers.stats(orgUID, {
      monthStart: monthStartDate(0),
      nextMonthStart: monthStartDate(1),
      lastMonthStart: monthStartDate(-1),
      fyStart: financialYearStartDate(org.FYStartMonth),
    });
    return { Data: stats };
  }

  // getCustomerTypes
  async getTypes() {
    return { Data: await this.customers.findCustomerTypes() };
  }

  // getNextCustomerNumber — number to pre-fill on the "new customer" form.
  async getNextNumber(orgUID: number) {
    const org = await this.orgSettings.get(orgUID);
    return { CustomerNumber: await this.creditSettings.getCustomerNextNumber(org) };
  }

  // getFormLookups — everything the customer form needs on open, in one round trip
  async getFormLookups(orgUID: number) {
    const [salutations, types, groups, next] = await Promise.all([
      this.lookups.salutations(),
      this.customers.findCustomerTypes(),
      this.groups.findActiveForDropdown(orgUID),
      // A missing number must not block the dropdowns; the field just stays empty
      this.getNextNumber(orgUID).catch(() => ({ CustomerNumber: "" })),
    ]);
    return { Salutations: salutations, CustomerTypes: types, CustomerGroups: groups, CustomerNumber: next.CustomerNumber };
  }

  private requireCustomerUID(customerUID: number | undefined, message: string): number {
    if (!customerUID || customerUID <= 0) throw new CiValidationError(message);
    return customerUID;
  }

  private toPickerCustomer(row: Row) {
    const customer: Record<string, unknown> = {
      CustomerUID: row.CustomerUID,
      Name: row.Name,
      Area: row.Area ?? "",
      MobileNumber: row.MobileNumber ?? "",
      Balance: row.ClosingBalance ?? 0,
      BalanceType: row.ClosingBalanceType ?? "Debit",
      CountryISO2: row.CountryISO2 ?? "IN",
    };
    if (row.ShipLine1 || row.ShipCity || row.ShipState) {
      customer.address = {
        Line1: row.ShipLine1 ?? "",
        Line2: row.ShipLine2 ?? "",
        City: row.ShipCity ?? "",
        State: row.ShipState ?? "",
        Pincode: row.ShipPincode ?? "",
      };
    }
    return customer;
  }
}
