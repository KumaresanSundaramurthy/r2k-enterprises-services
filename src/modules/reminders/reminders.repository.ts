import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

const RULES          = "Settings.ReminderRulesTbl";
const LOG            = "Security.CommunicationLogTbl";
const TRANS          = "Transaction.TransactionsTbl";
const DET            = "Transaction.TransDetailTbl";
const CUSTOMERS      = "Customers.CustomerTbl";
const USERS          = "Users.UserTbl";
const ORGS           = "Organisation.OrganisationTbl";
const INVOICE_MODULE = 103;

export interface ReminderRule {
  ReminderRuleUID: number;
  OrgUID: number;
  RuleName: string;
  Type: string;
  TriggerType: string | null;
  DayOffset: number;
  IsEnabled: number;
  SortOrder: number;
  MailSubject: string | null;
  MailBody: string | null;
  MailFrom: string | null;
  MailCC: string | null;
  MailBCC: string | null;
}

export interface InvoiceForPreview {
  TransUID: number;
  UniqueNumber: string;
  TransDate: Date | null;
  DueDate: Date | null;
  BalanceAmount: number;
  CustomerName: string;
  CustomerEmail: string;
  OrgName: string;
}

export interface InvoiceMatch {
  TransUID: number;
  UniqueNumber: string;
  CreatedBy: number;
  CustomerUID: number;
  CustomerName: string;
  CustomerEmail: string;
  DueDate: Date | null;
  BalanceAmount: number;
  TransDate: Date | null;
}

@Injectable()
export class RemindersRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  /**
   * @param orgUID - Organisation UID
   * @returns All reminder rules for the org ordered by SortOrder
   */
  listByOrg(orgUID: number): Promise<ReminderRule[]> {
    return this.read(RULES)
      .where({ OrgUID: orgUID })
      .orderBy("SortOrder", "asc")
      .select(
        "ReminderRuleUID", "RuleName", "Type", "TriggerType",
        "DayOffset", "IsEnabled", "SortOrder",
        "MailSubject", "MailBody", "MailFrom", "MailCC", "MailBCC"
      ) as Promise<ReminderRule[]>;
  }

  /**
   * @param orgUID - Organisation UID
   * @param id - ReminderRuleUID
   * @returns Single rule or undefined
   */
  findById(orgUID: number, id: number): Promise<ReminderRule | undefined> {
    return this.read(RULES)
      .where({ ReminderRuleUID: id, OrgUID: orgUID })
      .select(
        "ReminderRuleUID", "RuleName", "Type", "TriggerType",
        "DayOffset", "IsEnabled", "SortOrder",
        "MailSubject", "MailBody", "MailFrom", "MailCC", "MailBCC"
      )
      .first();
  }

  /**
   * @param row - Rule data to insert
   * @returns Inserted ReminderRuleUID
   */
  async create(row: {
    OrgUID: number;
    RuleName: string;
    Type: string;
    TriggerType: string | null;
    DayOffset: number;
    IsEnabled: number;
    SortOrder: number;
    CreatedBy: number;
    MailSubject?: string | null;
    MailBody?: string | null;
    MailFrom?: string | null;
    MailCC?: string | null;
    MailBCC?: string | null;
  }): Promise<number> {
    const [id] = await this.writer()(RULES).insert(row);
    return Number(id);
  }

  /**
   * @param id - ReminderRuleUID
   * @param orgUID - Organisation UID (scope guard)
   * @param patch - Fields to update
   */
  async update(
    id: number,
    orgUID: number,
    patch: Partial<{
      RuleName: string;
      DayOffset: number;
      IsEnabled: number;
      MailSubject: string | null;
      MailBody: string | null;
      MailFrom: string | null;
      MailCC: string | null;
      MailBCC: string | null;
      UpdatedBy: number;
    }>
  ): Promise<void> {
    await this.writer()(RULES).where({ ReminderRuleUID: id, OrgUID: orgUID }).update(patch);
  }

  /**
   * @param id - ReminderRuleUID
   * @param orgUID - Organisation UID (scope guard)
   */
  async delete(id: number, orgUID: number): Promise<void> {
    await this.writer()(RULES).where({ ReminderRuleUID: id, OrgUID: orgUID }).delete();
  }

  /**
   * @returns Distinct org UIDs that have at least one enabled rule
   */
  async activeOrgUIDs(): Promise<number[]> {
    const rows = await this.read(RULES).distinct("OrgUID").where({ IsEnabled: 1 });
    return rows.map((r: Record<string, unknown>) => Number(r.OrgUID));
  }

  /**
   * @param orgUID - Organisation UID
   * @returns All enabled rules for the org
   */
  enabledRules(orgUID: number): Promise<ReminderRule[]> {
    return this.read(RULES)
      .where({ OrgUID: orgUID, IsEnabled: 1 })
      .select(
        "ReminderRuleUID", "RuleName", "Type", "TriggerType",
        "DayOffset", "IsEnabled", "SortOrder",
        "MailSubject", "MailBody", "MailFrom", "MailCC", "MailBCC"
      ) as Promise<ReminderRule[]>;
  }

  /**
   * Invoices whose ValidityDate matches today shifted by -DayOffset days.
   * Also fetches customer name + email for the reminder email.
   * @param orgUID - Organisation UID
   * @param dayOffset - Signed day offset stored in the rule
   * @param today - YYYY-MM-DD
   * @returns Matching invoice rows with customer and date info
   */
  matchingInvoices(orgUID: number, dayOffset: number, today: string): Promise<InvoiceMatch[]> {
    const targetDate = this.read.raw("DATE_ADD(?, INTERVAL ? DAY)", [today, -dayOffset]);
    return this.read(`${TRANS} as T`)
      .select(
        "T.TransUID",
        "T.UniqueNumber",
        "T.CreatedBy",
        "T.PartyUID as CustomerUID",
        "T.BalanceAmount",
        "T.TransDate",
        "D.ValidityDate as DueDate",
        "C.Name as CustomerName",
        "C.EmailAddress as CustomerEmail"
      )
      .leftJoin(`${DET} as D`, (on) =>
        on.on("D.TransUID", "=", "T.TransUID").andOn(this.read.raw("D.FinancialYear = YEAR(T.TransDate)"))
      )
      .leftJoin(`${CUSTOMERS} as C`, "C.CustomerUID", "T.PartyUID")
      .where({ "T.OrgUID": orgUID, "T.ModuleUID": INVOICE_MODULE, "T.IsDeleted": 0, "T.IsActive": 1 })
      .whereIn("T.DocStatus", ["Issued", "Partial"])
      .where("T.BalanceAmount", ">", 0)
      .whereNotNull("D.ValidityDate")
      .whereNotNull("C.EmailAddress")
      .whereRaw("D.ValidityDate = ?", [targetDate]) as Promise<InvoiceMatch[]>;
  }

  /**
   * @param ruleUID - ReminderRuleUID
   * @param transUID - Transaction UID
   * @param today - YYYY-MM-DD
   * @returns True if an automatic email was already sent for this rule+invoice today
   */
  async alreadySent(ruleUID: number, transUID: number, today: string): Promise<boolean> {
    const row = await this.read(LOG)
      .where({ ReminderRuleUID: ruleUID, EntityUID: transUID, SentType: "Automatic" })
      .whereRaw("DATE(SentOn) = ?", [today])
      .first();
    return !!row;
  }

  /**
   * Insert one log row for a sent reminder (automatic or manual).
   * @param row - Full log data
   */
  async logSend(row: {
    OrgUID:          number;
    ReminderRuleUID: number;
    TransUID:        number;
    SentType:        "Manual" | "Automatic";
    SentByUserUID:   number | null;
    CustomerUID:     number;
    CustomerName:    string;
    ToEmail:         string;
    MailSubject:     string | null;
    MailBody:        string | null;
  }): Promise<void> {
    await this.writer()(LOG).insert({
      OrgUID:           row.OrgUID,
      CommType:         "Email",
      Provider:         "brevo_api",
      RecipientType:    "Customer",
      RecipientUID:     row.CustomerUID,
      RecipientName:    row.CustomerName,
      SentType:         row.SentType,
      ReminderRuleUID:  row.ReminderRuleUID,
      EntityUID:        row.TransUID,
      EntityType:       "Invoice",
      ModuleUID:        103,
      RecipientContact: row.ToEmail,
      Subject:          row.MailSubject ?? "",
      Message:          row.MailBody   ?? "",
      Status:           "Sent",
      ProviderResponse: null,
      SentBy:           row.SentByUserUID ?? 0,
      SentOn:           new Date().toISOString().slice(0, 19).replace("T", " "),
    });
  }

  /**
   * Security check: confirms a TransUID belongs to the given org.
   * @param orgUID - Organisation UID
   * @param transUID - Transaction UID to verify
   * @returns True if the transaction belongs to this org
   */
  async transOrgCheck(orgUID: number, transUID: number): Promise<boolean> {
    const row = await this.read(TRANS).where({ TransUID: transUID, OrgUID: orgUID }).select("TransUID").first();
    return !!row;
  }

  /**
   * @param before - YYYY-MM-DD; rows with FiredDate < before are deleted
   */
  async pruneLog(before: string): Promise<void> {
    await this.writer()(LOG)
      .whereIn("SentType", ["Automatic", "Manual"])
      .where("SentOn", "<", before)
      .delete();
  }

  /**
   * @param orgUID - Organisation UID
   * @returns Next SortOrder value for a new rule
   */
  async nextSortOrder(orgUID: number): Promise<number> {
    const row = await this.read(RULES).where({ OrgUID: orgUID }).max("SortOrder as mx").first();
    return Number(row?.mx ?? 0) + 1;
  }

  /**
   * @param orgUID - Organisation UID
   * @returns Org display name from OrganisationTbl
   */
  async orgName(orgUID: number): Promise<string> {
    const row = await this.read(ORGS).where({ OrgUID: orgUID }).select("Name").first<Record<string, unknown>>();
    return String(row?.Name ?? "");
  }

  /**
   * Fetch invoice + customer + org data needed to build a preview email.
   * @param orgUID - Organisation UID (scope guard)
   * @param transUID - Invoice TransUID
   * @returns Invoice preview data or undefined if not found
   */
  async fetchInvoiceForPreview(orgUID: number, transUID: number): Promise<InvoiceForPreview | undefined> {
    return this.read(`${TRANS} as T`)
      .select(
        "T.TransUID", "T.UniqueNumber", "T.TransDate", "T.BalanceAmount",
        "D.ValidityDate as DueDate",
        "C.Name as CustomerName", "C.EmailAddress as CustomerEmail",
        "O.Name as OrgName"
      )
      .leftJoin(`${DET} as D`, (on) =>
        on.on("D.TransUID", "=", "T.TransUID").andOn(this.read.raw("D.FinancialYear = YEAR(T.TransDate)"))
      )
      .leftJoin(`${CUSTOMERS} as C`, "C.CustomerUID", "T.PartyUID")
      .leftJoin(`${ORGS} as O`, "O.OrgUID", "T.OrgUID")
      .where({ "T.TransUID": transUID, "T.OrgUID": orgUID, "T.IsDeleted": 0 })
      .first<InvoiceForPreview>();
  }

  /**
   * Returns the first user (super admin) of the org for use as Reply-To.
   * @param orgUID - Organisation UID
   * @returns Email + full name, or null if none found
   */
  async orgSuperAdminEmail(orgUID: number): Promise<{ email: string; name: string } | null> {
    const row = await this.read(USERS)
      .where({ OrgUID: orgUID, IsDeleted: 0, IsActive: 1 })
      .select("EmailAddress", this.read.raw("CONCAT(FirstName, ' ', LastName) AS FullName"))
      .orderBy("UserUID", "asc")
      .first<Record<string, unknown>>();
    if (!row?.EmailAddress) return null;
    return { email: String(row.EmailAddress), name: String(row.FullName ?? "").trim() };
  }
}
