import { Injectable, Logger } from "@nestjs/common";
import { randomUUID, createHmac } from "crypto";
import { erpKnexRead, erpKnexWrite } from "../../config/erp-knex";
import { getRazorpayClient } from "../../config/razorpay";
import { SubscriptionBillingService } from "./subscription-billing.service";
import { billingFy, calcPlanEndDate } from "../../core/utils/billing-fy";
import { CustomerBalanceService } from "../../libraries/customer-balance/customer-balance.service";
import { CustomerCacheService } from "../../modules/customers/customer-cache.service";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { AccountLedgerService } from "../../libraries/account-ledger/account-ledger.service";
import { JournalService } from "../../libraries/journal/journal.service";
import { AuditLogService } from "../../libraries/audit-log/audit-log.service";
import { WriteContext } from "../../core/request/write-context";
import { todayDate } from "../../common/utils/php-compat";
import { DocumentPaymentsService } from "../../modules/transactions/document-payments.service";

type Row = Record<string, unknown>;

@Injectable()
export class RazorpayInvoiceService {
  private readonly logger = new Logger(RazorpayInvoiceService.name);

  constructor(
    private readonly billingOps: SubscriptionBillingService,
    private readonly customerBalance: CustomerBalanceService,
    private readonly customerCache: CustomerCacheService,
    private readonly orgSettings: OrgSettingsService,
    private readonly ledgers: AccountLedgerService,
    private readonly journal: JournalService,
    private readonly audit: AuditLogService,
    private readonly docPayments: DocumentPaymentsService
  ) {}

  // ── Webhook signature verification ───────────────────────────────────────────

  /**
   * @param rawBody - raw request body bytes
   * @param signature - value of the x-razorpay-signature header
   * @returns true when the HMAC-SHA256 matches RAZORPAY_WEBHOOK_SECRET
   */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET ?? "";
    const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
    return expected === signature;
  }

  // ── DB queries (ported from Razorpay_model.php) ───────────────────────────────

  /**
   * @param token - 10-char TransToken
   * @returns transaction stub with BalanceAmount, ModuleUID, DocStatus, OrgUID, TransUID
   */
  async getTransactionStub(token: string): Promise<Row | null> {
    const row = await erpKnexRead("Transaction.TransactionsTbl")
      .select("TransUID", "OrgUID", "ModuleUID", "DocStatus", "UniqueNumber", "BalanceAmount")
      .where({ TransToken: token, IsDeleted: 0, IsActive: 1 })
      .first();
    return row ?? null;
  }

  /**
   * Combined stub + customer info + org info for the public payment page — single query.
   * @param token - TransToken (UUID or 10-char)
   * @returns flat row: stub + PartyName/Mobile/Email + OrgName/OrgBrandName/OrgLogo
   */
  async getInvoiceInfoForPayPage(token: string): Promise<Row | null> {
    const row = await erpKnexRead("Transaction.TransactionsTbl as T")
      .leftJoin("Customers.CustomerTbl as C", erpKnexRead.raw("C.CustomerUID = T.PartyUID AND T.PartyType = 'C'"))
      .leftJoin("Organisation.OrganisationTbl as Org", "Org.OrgUID", "T.OrgUID")
      .select(
        "T.TransUID", "T.OrgUID", "T.ModuleUID", "T.DocStatus", "T.TransType",
        "T.UniqueNumber", "T.NetAmount", "T.PaidAmount", "T.BalanceAmount",
        "T.PartyType", "T.PartyUID",
        erpKnexRead.raw("COALESCE(C.Name, '') AS PartyName"),
        erpKnexRead.raw("COALESCE(C.MobileNumber, '') AS MobileNumber"),
        erpKnexRead.raw("COALESCE(C.EmailAddress, '') AS EmailAddress"),
        erpKnexRead.raw("COALESCE(Org.BrandName, Org.Name, '') AS OrgName"),
        erpKnexRead.raw("COALESCE(Org.Logo, '') AS OrgLogo")
      )
      .where({ "T.TransToken": token, "T.IsDeleted": 0, "T.IsActive": 1 })
      .first();
    return row ?? null;
  }

  /**
   * @param transUID - TransactionsTbl PK
   * @returns {PartyUID, PartyName, MobileNumber, EmailAddress}
   */
  async getInvoicePartyInfo(transUID: number): Promise<Row | null> {
    const row = await erpKnexRead("Transaction.TransactionsTbl as T")
      .leftJoin("Customers.CustomerTbl as C", erpKnexRead.raw("C.CustomerUID = T.PartyUID AND T.PartyType = 'C'"))
      .select(
        "T.PartyUID",
        erpKnexRead.raw("COALESCE(C.Name, '') AS PartyName"),
        erpKnexRead.raw("COALESCE(C.MobileNumber, '') AS MobileNumber"),
        erpKnexRead.raw("COALESCE(C.EmailAddress, '') AS EmailAddress")
      )
      .where({ "T.TransUID": transUID, "T.IsDeleted": 0 })
      .first();
    return row ?? null;
  }

  /**
   * Fetches receipt data by ReceiptToken for the public receipt page.
   * @param receiptToken - UUID stored in PaymentsTbl.ReceiptToken
   * @returns flat row: payment + invoice + org details, or null if not found
   */
  async getReceiptByToken(receiptToken: string): Promise<Row | null> {
    const row = await erpKnexRead("Transaction.PaymentsTbl as P")
      .leftJoin("Transaction.TransactionsTbl as T", "T.TransUID", "P.TransUID")
      .leftJoin("Organisation.OrganisationTbl as Org", "Org.OrgUID", "P.OrgUID")
      .leftJoin("Customers.CustomerTbl as C", erpKnexRead.raw("C.CustomerUID = P.PartyUID AND P.PartyType = 'C'"))
      .select(
        "P.PaymentUID", "P.Amount", "P.ReferenceNo", "P.Notes", "P.CreatedOn",
        "T.UniqueNumber", "T.NetAmount", "T.TransToken",
        erpKnexRead.raw("COALESCE(C.Name, '') AS PartyName"),
        erpKnexRead.raw("COALESCE(Org.BrandName, Org.Name, '') AS OrgName"),
        erpKnexRead.raw("COALESCE(Org.Logo, '') AS OrgLogo"),
        erpKnexRead.raw("COALESCE(Org.EmailAddress, '') AS OrgEmail"),
        erpKnexRead.raw("COALESCE(Org.MobileNumber, '') AS OrgMobile")
      )
      .where({ "P.ReceiptToken": receiptToken, "P.IsDeleted": 0 })
      .first();
    return row ?? null;
  }

  /**
   * Idempotency check — returns the existing payment row if the Razorpay payment was already recorded.
   * @param paymentId - Razorpay payment ID (pay_xxx)
   * @param orgUID
   */
  async getPaymentByRazorpayRef(paymentId: string, orgUID: number): Promise<Row | null> {
    const row = await erpKnexRead("Transaction.PaymentsTbl")
      .select("PaymentUID", "ReceiptToken")
      .where({ ReferenceNo: paymentId, OrgUID: orgUID, IsDeleted: 0 })
      .first();
    return row ?? null;
  }

  /**
   * Idempotency check — returns a subscription order row for this Razorpay payment.
   * @param paymentId - Razorpay payment ID
   */
  async getSubscriptionOrderByPaymentId(paymentId: string): Promise<Row | null> {
    const row = await erpKnexRead("Billing.SubscriptionOrdersTbl")
      .select("SubscriptionOrderUID", "OrgUID", "Status")
      .where({ RazorpayPaymentId: paymentId })
      .first();
    return row ?? null;
  }

  /**
   * @param orgUID
   * @returns most recent non-cancelled OrgSubscriptionTbl row {OrgSubUID, Status, SectorPlanUID}
   */
  async getSubscriptionRow(orgUID: number): Promise<Row | null> {
    const row = await erpKnexRead("Billing.OrgSubscriptionTbl")
      .select("OrgSubUID", "Status", "SectorPlanUID")
      .where("OrgUID", orgUID)
      .whereNotIn("Status", ["Cancelled"])
      .orderBy("OrgSubUID", "desc")
      .first();
    return row ?? null;
  }

  /**
   * @param sectorPlanUID
   * @returns {Price, DurationDays, PlanName}
   */
  async getSubscriptionPlanDetails(sectorPlanUID: number): Promise<Row | null> {
    const row = await erpKnexRead("Billing.SectorPlanTbl as SPT")
      .join("Billing.SubscriptionPlansTbl as SP", "SP.PlanUID", "SPT.PlanUID")
      .select("SPT.Price", "SPT.DurationDays", "SP.PlanName")
      .where("SPT.SectorPlanUID", sectorPlanUID)
      .first();
    return row ?? null;
  }

  /**
   * Finds the most suitable online payment type UID from Global.PaymentTypesTbl.
   * Preference order: keyword match (online/upi/razorpay/…) → first non-cash → first available.
   * @param _orgUID - unused (payment types are global, not org-scoped)
   * @returns PaymentTypeUID or 0 if none found
   */
  async getOnlinePaymentTypeUID(_orgUID = 0): Promise<number> {
    const rows = await erpKnexRead("Global.PaymentTypesTbl")
      .select("PaymentTypeUID", "Name", "IsCash")
      .where({ IsDeleted: 0, IsActive: 1 })
      .orderBy("PaymentTypeUID", "asc");

    const keywords = ["online", "upi", "razorpay", "net banking", "netbanking", "neft", "imps"];
    let firstNonCash = 0;

    for (const row of rows) {
      const lower = String(row.Name ?? "").toLowerCase();
      for (const kw of keywords) {
        if (lower.includes(kw)) return Number(row.PaymentTypeUID);
      }
      if (!firstNonCash && !row.IsCash) firstNonCash = Number(row.PaymentTypeUID);
    }

    return firstNonCash || (rows.length ? Number(rows[0].PaymentTypeUID) : 0);
  }

  // ── Business logic ────────────────────────────────────────────────────────────

  /**
   * Creates a Razorpay order for the pending balance on an invoice.
   * @param token - TransToken (UUID or 10-char) from the invoice share link
   * @returns order details for the Razorpay checkout modal
   */
  async createInvoiceOrder(token: string): Promise<Row> {
    if (!token || token.length > 40) throw new Error("Invalid invoice link.");

    const keyId = process.env.RAZORPAY_KEY_ID;
    if (!keyId || !process.env.RAZORPAY_KEY_SECRET) {
      throw new Error("Online payment is not currently enabled for this business.");
    }

    const stub = await this.getTransactionStub(token);
    if (!stub) throw new Error("Invoice not found.");
    if (Number(stub.ModuleUID) !== 103) throw new Error("Online payment is only available for invoices.");
    if (["Cancelled", "Rejected", "Draft"].includes(String(stub.DocStatus))) {
      throw new Error("This invoice cannot be paid online.");
    }

    const pendingAmt = Math.max(0, Math.round(Number(stub.BalanceAmount ?? 0) * 100) / 100);
    if (pendingAmt < 1) throw new Error("This invoice is already fully paid.");

    const custInfo = await this.getInvoicePartyInfo(Number(stub.TransUID));
    const orgUID = Number(stub.OrgUID);

    const orgRow = (await erpKnexRead("Organisation.OrganisationTbl")
      .select("BrandName", "Name")
      .where("OrgUID", orgUID)
      .first()) as Row | undefined;
    const orgName = String(orgRow?.BrandName ?? orgRow?.Name ?? "Invoice Payment").replace(/[<>"&]/g, "");

    const amountPaise = Math.round(pendingAmt * 100);
    const receiptId = "r2k_" + String(stub.UniqueNumber ?? "").replace(/[^A-Za-z0-9]/g, "") + "_" + Date.now();
    const orderNotes = {
      type: "invoice",
      trans_token: token,
      invoice: String(stub.UniqueNumber ?? ""),
    };

    const razorpay = getRazorpayClient();
    const order = await razorpay.orders.create({ amount: amountPaise, currency: "INR", receipt: receiptId, notes: orderNotes });

    return {
      Error: false,
      order_id: order.id,
      key_id: keyId,
      amount: amountPaise,
      currency: "INR",
      name: orgName,
      description: `Invoice ${String(stub.UniqueNumber ?? "")}`,
      prefill: {
        name: String(custInfo?.PartyName ?? ""),
        contact: String(custInfo?.MobileNumber ?? ""),
        email: String(custInfo?.EmailAddress ?? ""),
      },
      notes: orderNotes,
    };
  }

  /**
   * Verifies the Razorpay HMAC-SHA256 signature and records the invoice payment in ERP.
   * @param token - TransToken (UUID or 10-char)
   * @param rpOrderId - razorpay_order_id from the callback
   * @param rpPaymentId - razorpay_payment_id from the callback
   * @param rpSignature - razorpay_signature from the callback
   * @returns {Error, Message, receiptToken?}
   */
  async verifyAndRecordInvoicePayment(
    token: string,
    rpOrderId: string,
    rpPaymentId: string,
    rpSignature: string
  ): Promise<{ Error: boolean; Message: string; receiptToken?: string }> {
    if (!token || token.length > 40) throw new Error("Invalid invoice link.");
    if (!rpOrderId || !rpPaymentId || !rpSignature) throw new Error("Incomplete payment data. Please try again.");

    const keySecret = process.env.RAZORPAY_KEY_SECRET ?? "";
    const expected = createHmac("sha256", keySecret).update(`${rpOrderId}|${rpPaymentId}`).digest("hex");
    if (expected !== rpSignature) {
      throw new Error("Payment verification failed. Please contact support if money was deducted.");
    }

    const stub = await this.getTransactionStub(token);
    if (!stub) throw new Error("Invoice not found.");
    if (Number(stub.ModuleUID) !== 103) throw new Error("Invalid document type for payment.");

    const pendingAmt = Math.max(0, Math.round(Number(stub.BalanceAmount ?? 0) * 100) / 100);
    const orgUID = Number(stub.OrgUID);
    const transUID = Number(stub.TransUID);

    const existing = await this.getPaymentByRazorpayRef(rpPaymentId, orgUID);
    if (existing) {
      return { Error: false, Message: "Payment already recorded.", receiptToken: String(existing.ReceiptToken ?? "") };
    }

    if (pendingAmt < 0.01) {
      return { Error: false, Message: "Invoice is already fully paid." };
    }

    const custInfo = await this.getInvoicePartyInfo(transUID);
    if (!custInfo) throw new Error("Customer information could not be resolved.");

    const payTypeUID = await this.getOnlinePaymentTypeUID(orgUID);
    if (!payTypeUID) throw new Error("No online payment type is configured in Settings.");

    const receiptToken = randomUUID();
    const paymentDate = todayDate();
    const nowDate = new Date();
    /* April (month index 3) starts the Indian financial year */
    const transYear = nowDate.getMonth() >= 3 ? nowDate.getFullYear() : nowDate.getFullYear() - 1;

    await erpKnexWrite.transaction(async (trx) => {
      const { prefixUID, paymentNumber, uniqueNumber } = await this.docPayments.nextNumber(trx, orgUID, 110, paymentDate);

      const [paymentUID] = await trx("Transaction.PaymentsTbl").insert({
        OrgUID: orgUID,
        BranchUID: 1,
        TransUID: transUID,
        ModuleUID: 103,
        PaymentModuleUID: 110,
        PartyType: "C",
        PartyUID: Number(custInfo.PartyUID),
        PaymentTypeUID: payTypeUID,
        Amount: pendingAmt,
        BankAccountUID: null,
        ReferenceNo: rpPaymentId,
        Notes: "Online payment via Razorpay",
        PaymentDate: paymentDate,
        TransYear: transYear,
        PrefixUID: prefixUID,
        PaymentNumber: paymentNumber,
        UniqueNumber: uniqueNumber,
        PaymentSource: "Record",
        PaymentDirection: "In",
        IsFullyPaid: 1,
        ExcessAmount: 0,
        AppliedToTransUID: null,
        ReceiptToken: receiptToken,
        IsActive: 1,
        IsDeleted: 0,
        CreatedBy: 0,
        UpdatedBy: 0,
      });

      await trx.raw(
        `UPDATE Transaction.TransactionsTbl T
         JOIN (
           SELECT COALESCE(SUM(Amount), 0) AS TotalPaid
           FROM Transaction.PaymentsTbl
           WHERE TransUID = ? AND IsDeleted = 0 AND IsCancelled = 0
         ) P ON 1=1
         SET T.PaidAmount    = P.TotalPaid,
             T.BalanceAmount = T.NetAmount - P.TotalPaid,
             T.DocStatus     = CASE WHEN T.NetAmount <= P.TotalPaid THEN 'Paid' ELSE T.DocStatus END
         WHERE T.TransUID = ?`,
        [transUID, transUID]
      );

      await trx("Transaction.OnlinePaymentLogTbl").insert({
        PaymentUID: paymentUID,
        TransUID: transUID,
        OrgUID: orgUID,
        Gateway: "Razorpay",
        GatewayOrderId: rpOrderId,
        GatewayPaymentId: rpPaymentId,
        GatewaySignature: rpSignature,
        Amount: pendingAmt,
        Currency: "INR",
      });
    });

    const customerUID = Number(custInfo.PartyUID);
    const invoiceNumber = String(stub.UniqueNumber ?? "");

    await this._postPaymentAccounting(orgUID, transUID, customerUID, pendingAmt, rpPaymentId, invoiceNumber);

    if (customerUID > 0) {
      try {
        await this.customerBalance.recalcAndSync(orgUID, customerUID, 0);
        const org = await this.orgSettings.get(orgUID);
        await this.customerCache.refresh(orgUID, org.OrgToken, customerUID);
      } catch (err) {
        this.logger.warn(`Customer cache refresh after online payment failed: ${(err as Error).message}`);
      }
    }

    const amtStr = pendingAmt % 1 === 0 ? String(pendingAmt) : pendingAmt.toFixed(2);
    return { Error: false, Message: `Payment of ₹${amtStr} recorded successfully.`, receiptToken };
  }

  /**
   * Routes a payment.captured webhook event to the invoice or subscription handler.
   * @param event - parsed Razorpay webhook body
   */
  async handlePaymentCaptured(event: Row): Promise<void> {
    const payload = (event.payload as Row) ?? {};
    const entity = ((payload.payment as Row)?.entity ?? {}) as Row;
    const paymentId = String(entity.id ?? "");
    const orderId = String(entity.order_id ?? "");
    const notes = (entity.notes as Record<string, string>) ?? {};

    if (!paymentId) return;

    const noteType = String(notes.type ?? "");

    if (noteType === "invoice" && notes.trans_token) {
      await this._webhookRecordInvoicePayment(notes.trans_token, paymentId);
      return;
    }

    if (noteType === "subscription" && notes.org_uid) {
      await this._webhookRecordSubscriptionPayment(Number(notes.org_uid), Number(notes.sector_plan_uid ?? 0), orderId, paymentId);
      return;
    }

    /* New order-based flow: payOrder page creates orders with type:"order" in notes */
    if (noteType === "order" && notes.order_uid && notes.org_uid) {
      await this._webhookRecordOrderPayment(Number(notes.org_uid), Number(notes.order_uid), orderId, paymentId);
      return;
    }

    /* Unknown payment — last-resort idempotency check covers old orders created before notes were added */
    const knownOrder = await this.getSubscriptionOrderByPaymentId(paymentId);
    if (knownOrder) return;

    throw new Error(
      `Unrecognized payment captured. Manual verification needed. PaymentID: ${paymentId}, OrderID: ${orderId}`
    );
  }

  // ── Private accounting helpers ────────────────────────────────────────────────

  /**
   * Posts the customer ledger entry, payment journal, and audit log that the manual payment
   * flow writes via DocumentEffectsService. Called after the DB transaction commits so a
   * failure here never rolls back the payment that was already recorded.
   * @param orgUID
   * @param transUID - TransactionsTbl PK (used as paymentUID reference in the journal)
   * @param customerUID
   * @param amount - payment amount
   * @param rpPaymentId - Razorpay payment ID, stored in audit details
   * @param invoiceNumber - UniqueNumber for audit summary
   */
  private async _postPaymentAccounting(orgUID: number, transUID: number, customerUID: number, amount: number, rpPaymentId: string, invoiceNumber: string): Promise<void> {
    const ctx: WriteContext = { orgUID, userUID: 0, branchUID: 1, ipAddress: "", userAgent: "Razorpay" };
    const today = todayDate();
    const now = new Date();
    /* April (month index 3) starts the Indian financial year */
    const financialYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;

    /* Customer ledger credit + double-entry journal — both inside one transaction; non-fatal if the customer has no ledger */
    await this.journal.postAfterSave("Online invoice payment", async (trx) => {
      await this.ledgers.applyBalanceEntry(trx, ctx, "Customer", customerUID, amount, "Credit", transUID);
      await this.journal.postPayment(trx, { orgUID, direction: "received", paymentUID: transUID, date: today, financialYear, amount, partyUID: customerUID, entityType: "Customer", userUID: 0 });
    });

    await this.audit.log(ctx, {
      action: "RECORD_INVOICE_PAYMENT",
      entityType: "Invoice",
      entityUID: transUID,
      entityRef: invoiceNumber,
      summary: `Online payment ₹${amount} received for invoice ${invoiceNumber || `#${transUID}`} via Razorpay`,
      module: "Invoices",
      category: "PAYMENT",
      details: { amount, rpPaymentId },
    });
  }

  // ── Private webhook helpers ───────────────────────────────────────────────────

  /**
   * Recovers an invoice payment captured by Razorpay when the browser's verifyAndRecord never fired.
   */
  private async _webhookRecordInvoicePayment(token: string, paymentId: string): Promise<void> {
    const stub = await this.getTransactionStub(token);
    if (!stub || Number(stub.ModuleUID) !== 103) return;

    const existing = await this.getPaymentByRazorpayRef(paymentId, Number(stub.OrgUID));
    if (existing) return;

    const pendingAmt = Math.max(0, Math.round(Number(stub.BalanceAmount ?? 0) * 100) / 100);
    if (pendingAmt < 0.01) return;

    const orgUID = Number(stub.OrgUID);
    const transUID = Number(stub.TransUID);

    const custInfo = await this.getInvoicePartyInfo(transUID);
    if (!custInfo) throw new Error(`Customer not found. TransUID=${transUID}`);

    const payTypeUID = await this.getOnlinePaymentTypeUID(orgUID);
    if (!payTypeUID) throw new Error(`No online payment type configured. OrgUID=${orgUID}`);

    const paymentDate = todayDate();
    const nowDate = new Date();
    const transYear = nowDate.getMonth() >= 3 ? nowDate.getFullYear() : nowDate.getFullYear() - 1;

    await erpKnexWrite.transaction(async (trx) => {
      const { prefixUID, paymentNumber, uniqueNumber } = await this.docPayments.nextNumber(trx, orgUID, 110, paymentDate);

      const [paymentUID] = await trx("Transaction.PaymentsTbl").insert({
        OrgUID: orgUID,
        BranchUID: 1,
        TransUID: transUID,
        ModuleUID: 103,
        PaymentModuleUID: 110,
        PartyType: "C",
        PartyUID: Number(custInfo.PartyUID),
        PaymentTypeUID: payTypeUID,
        Amount: pendingAmt,
        BankAccountUID: null,
        ReferenceNo: paymentId,
        Notes: "Online payment via Razorpay (webhook recovery)",
        PaymentDate: paymentDate,
        TransYear: transYear,
        PrefixUID: prefixUID,
        PaymentNumber: paymentNumber,
        UniqueNumber: uniqueNumber,
        PaymentSource: "Record",
        PaymentDirection: "In",
        IsFullyPaid: 1,
        ExcessAmount: 0,
        AppliedToTransUID: null,
        ReceiptToken: randomUUID(),
        IsActive: 1,
        IsDeleted: 0,
        CreatedBy: 0,
        UpdatedBy: 0,
      });

      await trx.raw(
        `UPDATE Transaction.TransactionsTbl T
         JOIN (
           SELECT COALESCE(SUM(Amount), 0) AS TotalPaid
           FROM Transaction.PaymentsTbl
           WHERE TransUID = ? AND IsDeleted = 0 AND IsCancelled = 0
         ) P ON 1=1
         SET T.PaidAmount    = P.TotalPaid,
             T.BalanceAmount = T.NetAmount - P.TotalPaid,
             T.DocStatus     = CASE WHEN T.NetAmount <= P.TotalPaid THEN 'Paid' ELSE T.DocStatus END
         WHERE T.TransUID = ?`,
        [transUID, transUID]
      );

      await trx("Transaction.OnlinePaymentLogTbl").insert({
        PaymentUID: paymentUID,
        TransUID: transUID,
        OrgUID: orgUID,
        Gateway: "Razorpay",
        GatewayOrderId: null,
        GatewayPaymentId: paymentId,
        GatewaySignature: null,
        Amount: pendingAmt,
        Currency: "INR",
      });
    });

    const customerUID = Number(custInfo.PartyUID);
    const invoiceNumber = String(stub.UniqueNumber ?? "");

    await this._postPaymentAccounting(orgUID, transUID, customerUID, pendingAmt, paymentId, invoiceNumber);

    if (customerUID > 0) {
      try {
        await this.customerBalance.recalcAndSync(orgUID, customerUID, 0);
        const org = await this.orgSettings.get(orgUID);
        await this.customerCache.refresh(orgUID, org.OrgToken, customerUID);
      } catch (err) {
        this.logger.warn(`Customer cache refresh after webhook payment failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Recovers a subscription order payment when the browser closed before confirmOrderPayment ran.
   * Idempotent: safe to call if confirmOrderPayment already processed the order.
   * @param orgUID
   * @param orderUID - SubscriptionOrdersTbl PK
   * @param orderId  - Razorpay order ID
   * @param paymentId - Razorpay payment ID
   */
  private async _webhookRecordOrderPayment(orgUID: number, orderUID: number, orderId: string, paymentId: string): Promise<void> {
    if (orgUID <= 0 || orderUID <= 0) throw new Error("Invalid orgUID or orderUID in webhook notes.");

    /* Idempotency: skip if the order is already processed */
    const orderCheck = (await erpKnexRead("Billing.SubscriptionOrdersTbl")
      .select("OrderUID", "Status", "SectorPlanUID", "RenewalType", "DueDate")
      .where({ OrderUID: orderUID, OrgUID: orgUID })
      .first()) as Row | undefined;

    if (!orderCheck) return;
    if (String(orderCheck.Status) !== "Pending") return;

    const now = new Date().toISOString().replace("T", " ").slice(0, 19);

    /* Atomic mark Paid — prevents double-processing with a concurrent confirmOrderPayment */
    const markedCount = await erpKnexWrite("Billing.SubscriptionOrdersTbl")
      .where({ OrderUID: orderUID, OrgUID: orgUID, Status: "Pending" })
      .update({ Status: "Paid", IsPaid: 1, PaidOn: now, PaymentMode: "Razorpay" });

    if (!markedCount) return;

    /* Cancel any other pending orders for this org */
    await erpKnexWrite("Billing.SubscriptionOrdersTbl")
      .where({ OrgUID: orgUID, Status: "Pending" })
      .whereNot({ OrderUID: orderUID })
      .update({ Status: "Cancelled" });

    const sectorPlanUID = Number(orderCheck.SectorPlanUID);
    const renewalType = String(orderCheck.RenewalType ?? "");

    /* Activate plan for Renewal and Upgrade orders (not for Reactivation which keeps the existing plan) */
    if (renewalType === "Renewal" || renewalType === "Upgrade") {
      const planRow = (await erpKnexRead("Billing.SectorPlanTbl")
        .select("GracePeriodDays")
        .where({ SectorPlanUID: sectorPlanUID })
        .first()) as Row | undefined;

      if (planRow) {
        /* DueDate is computed at order-create time for both Renewal (future EndDate) and Upgrade (fresh cycle) */
        const endDate = String(orderCheck.DueDate ?? "").slice(0, 10);
        const fy = billingFy("long");

        await erpKnexWrite.raw(
          "UPDATE Billing.OrgSubscriptionTbl SET SectorPlanUID=?, FinancialYear=?, EndDate=?, Status='Active', GracePeriodDays=?, UpdatedBy=NULL, UpdatedOn=? WHERE OrgUID=? AND Status NOT IN ('Cancelled') ORDER BY StartDate DESC LIMIT 1",
          [sectorPlanUID, fy, endDate, Number(planRow.GracePeriodDays), now, orgUID]
        );

        await this.billingOps.applyPlanMenuFilter(orgUID, sectorPlanUID);
      }
    }

    /* Fire-and-forget invoice — webhook has no rpSignature; pass empty string */
    this.billingOps
      .createPaymentAndInvoice(orgUID, orderUID, null, renewalType, orderId, paymentId, "", "Razorpay", now, "")
      .catch((err: unknown) =>
        this.logger.error(
          `_webhookRecordOrderPayment createPaymentAndInvoice failed: ${err instanceof Error ? err.message : String(err)}`
        )
      );
  }

  /**
   * Recovers a subscription payment captured by Razorpay when the browser's confirmPayment never fired.
   * Mirrors per-flow logic in Signuppayment::confirmPayment() / Subscriptionrenew::confirmPayment().
   */
  private async _webhookRecordSubscriptionPayment(orgUID: number, sectorPlanUID: number, orderId: string, paymentId: string): Promise<void> {
    const existing = await this.getSubscriptionOrderByPaymentId(paymentId);
    if (existing) return;

    if (orgUID <= 0 || sectorPlanUID <= 0) throw new Error("Invalid orgUID or sectorPlanUID in webhook notes.");

    const subRow = await this.getSubscriptionRow(orgUID);
    if (!subRow) throw new Error(`Subscription row not found. OrgUID=${orgUID}`);

    const flow =
      subRow.Status === "PendingPayment" ? "signup"
      : subRow.Status === "Expired" ? "renewal"
      : subRow.Status === "Active" ? "upgrade"
      : null;

    if (!flow) throw new Error(`Unexpected subscription status: ${subRow.Status} OrgUID=${orgUID}`);

    const plan = await this.getSubscriptionPlanDetails(sectorPlanUID);
    if (!plan) throw new Error(`Plan not found. SectorPlanUID=${sectorPlanUID}`);

    await this.billingOps.applyPlanMenuFilter(orgUID, sectorPlanUID);

    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    const endDate = calcPlanEndDate(Number(plan.DurationDays));
    const orgSubUID = Number(subRow.OrgSubUID);
    const fy = billingFy("long");
    const price = Number(plan.Price);

    if (flow === "signup") {
      await erpKnexWrite("Billing.OrgSubscriptionTbl").where("OrgSubUID", orgSubUID).update({ Status: "Active" });
      await erpKnexWrite("Billing.SubscriptionOrdersTbl")
        .where({ OrgUID: orgUID, Status: "Pending" })
        .update({ Status: "Paid", IsPaid: 1, PaidOn: now, PaymentMode: "Razorpay", RazorpayOrderId: orderId, RazorpayPaymentId: paymentId });

    } else if (flow === "renewal") {
      await erpKnexWrite("Billing.OrgSubscriptionTbl")
        .where("OrgSubUID", orgSubUID)
        .update({ SectorPlanUID: sectorPlanUID, Status: "Active", EndDate: endDate });

      await erpKnexWrite("Billing.SubscriptionOrdersTbl").insert({
        OrgUID: orgUID, SectorPlanUID: sectorPlanUID, OrgSubUID: orgSubUID, RenewalType: "Renewal",
        DueDate: endDate, Amount: price, DiscountAmount: 0, TaxAmount: 0, NetAmount: price,
        FinancialYear: fy, Status: "Paid", IsPaid: 1, PaidOn: now,
        PaymentMode: "Razorpay", RazorpayOrderId: orderId, RazorpayPaymentId: paymentId, CreatedBy: null,
      });

    } else {
      await erpKnexWrite("Billing.SubscriptionOrdersTbl").insert({
        OrgUID: orgUID, SectorPlanUID: sectorPlanUID, OrgSubUID: orgSubUID, RenewalType: "Upgrade",
        DueDate: now, Amount: price, DiscountAmount: 0, TaxAmount: 0, NetAmount: price,
        FinancialYear: fy, Status: "Paid", IsPaid: 1, PaidOn: now,
        PaymentMode: "Razorpay", RazorpayOrderId: orderId, RazorpayPaymentId: paymentId, CreatedBy: null,
      });
    }
  }
}
