import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { Request } from "express";
import { AllowExpiredSub, CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess, CiValidationError } from "../../core/response/ci-response";
import { toInt } from "../../common/utils/php-compat";
import { TelegramNotifier } from "../../libraries/telegram/telegram-notifier";
import { RedisService } from "../../common/redis/redis.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { SessionService } from "../services/session.service";
import { RazorpaySubscriptionService } from "../services/razorpay-subscription.service";
import { SubscriptionBillingService } from "../services/subscription-billing.service";
import { BillingPlanService } from "../services/billing-plan.service";
import { ErpSessionPayload, ErpSessionContext } from "../interfaces/erp-session.interface";
import { getRazorpayClient } from "../../config/razorpay";

class GetPlanChangeOptionsDto {
  @Allow() sectorPlanUID!: number;
}

class InitiatePaymentDto {
  @Allow() sectorPlanUID!: number;
  @Allow() amount!: number;
  @Allow() option!: string;
}

class ConfirmPlanChangeDto {
  @Allow() sectorPlanUID!: number;
  @Allow() amount!: number;
  @Allow() option!: string;
  @Allow() razorpay_order_id!: string;
  @Allow() razorpay_payment_id!: string;
  @Allow() razorpay_signature!: string;
  @Allow() scheduled_start?: string;
  @Allow() scheduled_end?: string;
}

class ChangePlanDto {
  @Allow() sectorPlanUID!: number;
}

class RecordPaymentDto {
  @Allow() order_uid!: number;
  @Allow() mode!: string;
  @Allow() amount!: number;
}

class CreateUpgradeOrderDto {
  @Allow() sectorPlanUID!: number;
}

class CreateRenewalOrderDto {
  @Allow() sectorPlanUID!: number;
}

class CreateOrderPaymentDto {
  @Allow() order_uid!: number;
}

class ConfirmOrderPaymentDto {
  @Allow() order_uid!: number;
  @Allow() razorpay_order_id!: string;
  @Allow() razorpay_payment_id!: string;
  @Allow() razorpay_signature!: string;
}

/** Browser-direct subscription management endpoints — called from subscription JS views. */
@ApiTags("Subscription")
@ApiBearerAuth()
@Controller("api/subscription")
@UseGuards(CiJwtGuard)
@AllowExpiredSub()
@UseFilters(CiExceptionFilter)
export class SubscriptionController {
  constructor(
    private readonly redis: RedisService,
    private readonly upstash: UpstashService,
    private readonly session: SessionService,
    private readonly billingOps: SubscriptionBillingService,
    private readonly billingPlan: BillingPlanService,
    private readonly razorpay: RazorpaySubscriptionService
  ) {}

  /** Plan change options: lock status, scheduled change, billing details, module comparison. */
  @Post("getPlanChangeOptions")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Get lock status, scheduled change, billing details and module diff for a plan change" })
  async getPlanChangeOptions(@Body() dto: GetPlanChangeOptionsDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const [lockStatus, scheduledChange, details, modules] = await Promise.all([
      this.billingPlan.getPlanChangeLockStatus(orgUID),
      this.billingPlan.getScheduledPlanChange(orgUID),
      this.billingPlan.calculatePlanChangeDetails(orgUID, newSectorPlanUID),
      this.billingPlan.getModuleComparison(orgUID, newSectorPlanUID),
    ]);

    return ciSuccess({ LockStatus: lockStatus, ScheduledChange: scheduledChange, Details: details, Modules: modules });
  }

  /** Create a Razorpay order for a plan change with the given pro-rated amount. */
  @Post("initiatePayment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create Razorpay order for plan change (custom pro-rated amount)" })
  async initiatePayment(@Body() dto: InitiatePaymentDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);
    const amount = Math.round(Number(dto.amount) * 100); // paisa

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");
    if (amount <= 0) throw new CiValidationError("Amount must be greater than zero.");

    const orgName = String(session.Org?.OrgName ?? "");
    const orgEmail = String(session.User?.EmailAddress ?? "");
    const razorpayClient = getRazorpayClient();

    const rpOrder = await razorpayClient.orders.create({
      amount,
      currency: "INR",
      receipt: `plan_${orgUID}_${Date.now()}`,
      notes: { orgUID: String(orgUID), sectorPlanUID: String(newSectorPlanUID), option: dto.option ?? "" },
    } as Parameters<typeof razorpayClient.orders.create>[0]);

    return ciSuccess({
      OrderId: rpOrder.id,
      Amount: rpOrder.amount,
      Currency: rpOrder.currency,
      OrgName: orgName,
      OrgEmail: orgEmail,
      KeyId: process.env.RAZORPAY_KEY_ID ?? "",
    });
  }

  /** Verify Razorpay signature, then apply plan change or schedule it. */
  @Post("confirmPlanChange")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify Razorpay payment and apply or schedule the plan change" })
  async confirmPlanChange(@Body() dto: ConfirmPlanChangeDto, @Req() req: Request) {
    const { session, sessionKey } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const userUID = toInt(session.User.UserUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");
    if (!dto.razorpay_order_id || !dto.razorpay_payment_id || !dto.razorpay_signature) {
      throw new CiValidationError("Missing payment credentials.");
    }

    const isValid = this.razorpay.verifySignature(dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature);
    if (!isValid) throw new CiValidationError("Payment verification failed. Please contact support.");

    const { paymentMode, bankRrn } = await this.razorpay.fetchPaymentDetails(dto.razorpay_payment_id);
    const adminRoleUID = await this.billingPlan.getFirstAdminRoleUID(orgUID);
    const amount = Number(dto.amount ?? 0);

    const isScheduled = ["UB", "DC"].includes(String(dto.option ?? "").toUpperCase());

    let result: Record<string, unknown>;

    if (isScheduled) {
      if (!dto.scheduled_start || !dto.scheduled_end) throw new CiValidationError("Scheduled dates are required.");
      const changeType = String(dto.option ?? "").toUpperCase() === "UB" ? "Upgrade" : "Downgrade";
      result = await this.billingPlan.schedulePlanChange(
        orgUID, newSectorPlanUID, changeType, String(dto.option ?? "").toUpperCase(),
        dto.scheduled_start, dto.scheduled_end, adminRoleUID, userUID,
        { paid: true, mode: paymentMode, amount, discount: 0, tax: 0, notes: null, paymentId: dto.razorpay_payment_id, gatewayOrderId: dto.razorpay_order_id, gatewaySignature: dto.razorpay_signature }
      );
    } else {
      const details = await this.billingPlan.calculatePlanChangeDetails(orgUID, newSectorPlanUID);
      const changeType = String(details.ChangeType ?? "Upgrade");
      result = await this.billingPlan.changePlan(
        orgUID, newSectorPlanUID, changeType, adminRoleUID, userUID,
        { paid: true, mode: paymentMode, amount, discount: 0, tax: 0, notes: null, paymentId: dto.razorpay_payment_id, gatewayOrderId: dto.razorpay_order_id, gatewaySignature: dto.razorpay_signature }
      );

      await this._refreshSession(sessionKey, session, newSectorPlanUID, String(result.EndDate ?? "")).catch((err: unknown) =>
        TelegramNotifier.error("SubscriptionController::confirmPlanChange::refreshSession", err, { orgUID, userUID })
      );
      await this._bustOrgMenuCache(orgUID, session.Org.OrgToken).catch((err: unknown) =>
        TelegramNotifier.error("SubscriptionController::confirmPlanChange::bustMenuCache", err, { orgUID, userUID })
      );
    }

    return ciSuccess({ ...result, Scheduled: isScheduled });
  }

  /** Customer-facing: create a pending Upgrade order and return OrderUID for Razorpay payment. */
  @Post("createUpgradeOrder")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create a pending upgrade order; redirect to payOrder/{OrderUID} for Razorpay payment" })
  async createUpgradeOrder(@Body() dto: CreateUpgradeOrderDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID           = toInt(session.Org.OrgUID);
    const userUID          = toInt(session.User.UserUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const { erpKnexWrite } = await import("../../config/erp-knex");
    const { erpKnexRead }  = await import("../../config/erp-knex");
    const { billingFy }    = await import("../../core/utils/billing-fy");

    /* Serialize concurrent upgrade requests for the same org — prevents duplicate Pending orders */
    const lockName = `upgrade-org-${orgUID}`;
    const [lockRows] = await erpKnexWrite.raw("SELECT GET_LOCK(?, 5) AS locked", [lockName]) as [Array<{ locked: number }>, unknown];
    if (!lockRows?.[0]?.locked) {
      throw new CiValidationError("Another upgrade is already in progress for this account. Please try again in a moment.");
    }

    try {
      /* Delete stale pending upgrade orders — fresh one will be created below */
      await erpKnexWrite("Billing.SubscriptionOrdersTbl")
        .where({ OrgUID: orgUID, RenewalType: "Upgrade", Status: "Pending" })
        .delete();

      const plan = (await erpKnexRead("Billing.SectorPlanTbl as SPT")
        .join("Billing.SubscriptionPlansTbl as SP", "SP.PlanUID", "SPT.PlanUID")
        .select("SPT.TaxableAmount", "SPT.TaxAmount", "SPT.TotalAmount", "SPT.DurationDays", "SPT.TaxRate", "SP.PlanName")
        .where({ "SPT.SectorPlanUID": newSectorPlanUID, "SPT.IsActive": 1 })
        .first()) as Record<string, unknown> | undefined;

      if (!plan) throw new CiValidationError("Invalid or inactive plan selected.");
      if (Number(plan.TotalAmount ?? 0) <= 0) throw new CiValidationError("Plan amount must be greater than zero.");

      /* Fetch current subscription for pro-ration credit calculation */
      const curSub = (await erpKnexRead("Billing.OrgSubscriptionTbl as OS")
        .join("Billing.SectorPlanTbl as SPT2", "SPT2.SectorPlanUID", "OS.SectorPlanUID")
        .select(
          "OS.OrgSubUID", "OS.SectorPlanUID as CurrentSectorPlanUID", "OS.EndDate",
          "SPT2.Price as CurrentTotal",
          "SPT2.DurationDays as CurrentDuration",
          erpKnexRead.raw("GREATEST(0, DATEDIFF(OS.EndDate, CURDATE())) AS DaysRemaining")
        )
        .where("OS.OrgUID", orgUID)
        .whereNotIn("OS.Status", ["Cancelled"])
        .orderBy("OS.StartDate", "desc")
        .first()) as Record<string, unknown> | undefined;

      /* Validate that selected plan is actually more expensive than current */
      if (curSub && Number(plan.TotalAmount ?? 0) <= Number(curSub.CurrentTotal ?? 0)) {
        throw new CiValidationError("Selected plan is not an upgrade from your current plan.");
      }

      const now     = new Date().toISOString().replace("T", " ").slice(0, 19);
      const fyValue = billingFy("long");

      const daysRemaining = Math.max(0, toInt(curSub?.DaysRemaining ?? 0));
      const curTotal      = Number(curSub?.CurrentTotal ?? 0);
      const curDuration   = Math.max(1, toInt(curSub?.CurrentDuration ?? 30));

      /* Credit = unused value of current plan (daily rate × days remaining) */
      const credit    = Math.round((curTotal / curDuration) * daysRemaining * 100) / 100;
      const newTotal  = Number(plan.TotalAmount ?? 0);
      const newDuration = Math.max(1, toInt(plan.DurationDays ?? 30));
      const taxRate   = Number(plan.TaxRate ?? 18);

      /* Final amount = new plan total − credit; split back into base + tax */
      const netAmount  = Math.max(0, Math.round((newTotal - credit) * 100) / 100);
      const netTaxable = Math.round(netAmount * 100 / (100 + taxRate) * 100) / 100;
      const netTax     = Math.round((netAmount - netTaxable) * 100) / 100;

      /* New end date starts from today (fresh cycle) */
      const { calcPlanEndDate } = await import("../../core/utils/billing-fy");
      const newEndDate = calcPlanEndDate(newDuration, undefined);

      if (netAmount < 1) throw new CiValidationError("Upgrade amount is too low to process. Your plans may have similar pricing.");

      const [orderUID] = await erpKnexWrite("Billing.SubscriptionOrdersTbl").insert({
        OrgUID:            orgUID,
        SectorPlanUID:     newSectorPlanUID,
        OrgSubUID:         curSub ? toInt(curSub.OrgSubUID) : null,
        PrevSectorPlanUID: curSub ? toInt(curSub.CurrentSectorPlanUID) : null,
        FinancialYear:     fyValue,
        RenewalType:       "Upgrade",
        OrderDate:         now,
        DueDate:           newEndDate,
        Amount:            netTaxable,
        DiscountAmount:    0,
        TaxAmount:         netTax,
        NetAmount:         netAmount,
        Status:            "Pending",
        CreatedBy:         userUID || null,
      });

      return ciSuccess({ OrderUID: orderUID, Message: "Upgrade order created. Proceed to payment." });
    } finally {
      await erpKnexWrite.raw("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => {});
    }
  }

  /** Customer-facing: create a pending Renewal order (any plan, full price, no pro-ration) and return OrderUID. */
  @Post("createRenewalOrder")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create a pending renewal order for any plan at full price; redirect to payOrder/{OrderUID}" })
  async createRenewalOrder(@Body() dto: CreateRenewalOrderDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID           = toInt(session.Org.OrgUID);
    const userUID          = toInt(session.User.UserUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const { erpKnexWrite, erpKnexRead } = await import("../../config/erp-knex");
    const { billingFy, calcPlanEndDate } = await import("../../core/utils/billing-fy");

    const lockName = `renew-org-${orgUID}`;
    const [lockRows] = await erpKnexWrite.raw("SELECT GET_LOCK(?, 5) AS locked", [lockName]) as [Array<{ locked: number }>, unknown];
    if (!lockRows?.[0]?.locked) {
      throw new CiValidationError("Another renewal is already in progress for this account. Please try again.");
    }

    try {
      /* Delete stale pending Renewal orders before creating a fresh one */
      await erpKnexWrite("Billing.SubscriptionOrdersTbl")
        .where({ OrgUID: orgUID, RenewalType: "Renewal", Status: "Pending" })
        .delete();

      const plan = (await erpKnexRead("Billing.SectorPlanTbl as SPT")
        .join("Billing.SubscriptionPlansTbl as SP", "SP.PlanUID", "SPT.PlanUID")
        .select("SPT.TaxableAmount", "SPT.TaxAmount", "SPT.TotalAmount", "SPT.DurationDays", "SPT.TaxRate", "SP.PlanName")
        .where({ "SPT.SectorPlanUID": newSectorPlanUID, "SPT.IsActive": 1 })
        .first()) as Record<string, unknown> | undefined;

      if (!plan) throw new CiValidationError("Invalid or inactive plan selected.");
      if (Number(plan.TotalAmount ?? 0) <= 0) throw new CiValidationError("Plan amount must be greater than zero.");

      /* Fetch current subscription EndDate to extend from (if still in future) */
      const curSub = (await erpKnexRead("Billing.OrgSubscriptionTbl as OS")
        .select("OS.OrgSubUID", "OS.SectorPlanUID as CurrentSectorPlanUID", "OS.EndDate")
        .where("OS.OrgUID", orgUID)
        .whereNotIn("OS.Status", ["Cancelled"])
        .orderBy("OS.StartDate", "desc")
        .first()) as Record<string, unknown> | undefined;

      /* New cycle: extend from current EndDate if future, otherwise start from today */
      const newDuration = Math.max(1, toInt(plan.DurationDays ?? 30));
      const newEndDate  = calcPlanEndDate(newDuration, curSub?.EndDate as string | undefined);

      const now     = new Date().toISOString().replace("T", " ").slice(0, 19);
      const fyValue = billingFy("long");

      const [orderUID] = await erpKnexWrite("Billing.SubscriptionOrdersTbl").insert({
        OrgUID:            orgUID,
        SectorPlanUID:     newSectorPlanUID,
        OrgSubUID:         curSub ? toInt(curSub.OrgSubUID) : null,
        PrevSectorPlanUID: curSub ? toInt(curSub.CurrentSectorPlanUID) : null,
        FinancialYear:     fyValue,
        RenewalType:       "Renewal",
        OrderDate:         now,
        DueDate:           newEndDate,
        Amount:            Number(plan.TaxableAmount ?? 0),
        DiscountAmount:    0,
        TaxAmount:         Number(plan.TaxAmount ?? 0),
        NetAmount:         Number(plan.TotalAmount ?? 0),
        Status:            "Pending",
        CreatedBy:         userUID || null,
      });

      return ciSuccess({ OrderUID: orderUID, NewEndDate: newEndDate, Message: "Renewal order created. Proceed to payment." });
    } finally {
      await erpKnexWrite.raw("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => {});
    }
  }

  /** Admin dashboard: manual plan change (no payment). */
  @Post("changePlan")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Admin dashboard manual plan change (no payment required)" })
  async changePlan(@Body() dto: ChangePlanDto, @Req() req: Request) {
    const { session, sessionKey } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const userUID = toInt(session.User.UserUID);
    const newSectorPlanUID = toInt(dto.sectorPlanUID);

    if (newSectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const adminRoleUID = await this.billingPlan.getFirstAdminRoleUID(orgUID);
    const result = await this.billingPlan.changePlan(
      orgUID, newSectorPlanUID, "Manual", adminRoleUID, userUID,
      { paid: false, mode: null, amount: 0, discount: 0, tax: 0, notes: null }
    );

    await this._refreshSession(sessionKey, session, newSectorPlanUID, String(result.EndDate ?? "")).catch((err: unknown) =>
      TelegramNotifier.error("SubscriptionController::changePlan::refreshSession", err, { orgUID, userUID })
    );
    await this._bustOrgMenuCache(orgUID, session.Org.OrgToken).catch((err: unknown) =>
      TelegramNotifier.error("SubscriptionController::changePlan::bustMenuCache", err, { orgUID, userUID })
    );

    return ciSuccess(result);
  }

  /** Admin dashboard: renew current plan (no payment). */
  @Post("renewPlan")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Admin dashboard manual plan renewal (no payment required)" })
  async renewPlan(@Req() req: Request) {
    const { session, sessionKey } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const userUID = toInt(session.User.UserUID);

    const sub = await this.billingPlan.getOrgSubscription(orgUID);
    if (!sub || !sub.SectorPlanUID) throw new CiValidationError("No active subscription found.");

    const curSectorPlanUID = toInt(sub.SectorPlanUID);
    const adminRoleUID = await this.billingPlan.getFirstAdminRoleUID(orgUID);
    const result = await this.billingPlan.changePlan(
      orgUID, curSectorPlanUID, "Renewal", adminRoleUID, userUID,
      { paid: false, mode: null, amount: 0, discount: 0, tax: 0, notes: null }
    );

    await this._refreshSession(sessionKey, session, curSectorPlanUID, String(result.EndDate ?? "")).catch((err: unknown) =>
      TelegramNotifier.error("SubscriptionController::renewPlan::refreshSession", err, { orgUID, userUID })
    );
    await this._bustOrgMenuCache(orgUID, session.Org.OrgToken).catch((err: unknown) =>
      TelegramNotifier.error("SubscriptionController::renewPlan::bustMenuCache", err, { orgUID, userUID })
    );

    return ciSuccess(result);
  }

  /** Record a manual payment against a pending subscription order. */
  @Post("recordPayment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Record manual payment on a pending subscription order" })
  async recordPayment(@Body() dto: RecordPaymentDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const orderUID = toInt(dto.order_uid);
    const amount = Number(dto.amount ?? 0);
    const mode = String(dto.mode ?? "").trim();

    if (orderUID <= 0) throw new CiValidationError("Invalid order.");
    if (amount <= 0) throw new CiValidationError("Amount must be greater than zero.");
    if (!mode) throw new CiValidationError("Payment mode is required.");

    await this.billingPlan.recordPayment(orgUID, orderUID, mode, amount);
    return ciSuccess({ ok: true });
  }

  /** Create a Razorpay order for an existing pending subscription order. */
  @Post("createOrderPayment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create Razorpay order for an existing pending subscription order" })
  async createOrderPayment(@Body() dto: CreateOrderPaymentDto, @Req() req: Request) {
    const { session } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const orderUID = toInt(dto.order_uid);

    if (orderUID <= 0) throw new CiValidationError("Invalid order.");

    const orderRow = await this.billingPlan.getPendingOrder(orgUID, orderUID);
    if (!orderRow) throw new CiValidationError("Pending order not found.");

    const amount = Math.round(Number(orderRow.NetAmount ?? 0) * 100); // paisa
    if (amount <= 0) throw new CiValidationError("Order amount must be greater than zero.");

    const razorpayClient = getRazorpayClient();
    const rpOrder = await razorpayClient.orders.create({
      amount,
      currency: "INR",
      receipt: `ord_${orgUID}_${orderUID}`,
      /* type:"order" lets the webhook route this to _webhookRecordOrderPayment
         so the plan activates even if the browser closes before confirmOrderPayment runs. */
      notes: { type: "order", org_uid: String(orgUID), order_uid: String(orderUID) },
    } as Parameters<typeof razorpayClient.orders.create>[0]);

    return ciSuccess({
      OrderId: rpOrder.id,
      Amount: rpOrder.amount,
      Currency: rpOrder.currency,
      OrgName: String(session.Org?.OrgName ?? ""),
      OrgEmail: String(session.User?.EmailAddress ?? ""),
      KeyId: process.env.RAZORPAY_KEY_ID ?? "",
      SubscriptionOrderUID: orderUID,
    });
  }

  /** Verify Razorpay payment for a pending order and trigger invoice generation. */
  @Post("confirmOrderPayment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify Razorpay payment for pending order, mark paid, and fire invoice" })
  async confirmOrderPayment(@Body() dto: ConfirmOrderPaymentDto, @Req() req: Request) {
    const { session, sessionKey } = await this._loadSession(req);
    const orgUID = toInt(session.Org.OrgUID);
    const orderUID = toInt(dto.order_uid);

    if (orderUID <= 0) throw new CiValidationError("Invalid order.");
    if (!dto.razorpay_order_id || !dto.razorpay_payment_id || !dto.razorpay_signature) {
      throw new CiValidationError("Missing payment credentials.");
    }

    const isValid = this.razorpay.verifySignature(dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature);
    if (!isValid) throw new CiValidationError("Payment verification failed. Please contact support.");

    const hasPayment = await this.billingOps.orderHasPayment(orderUID);
    if (hasPayment) return ciSuccess({ ok: true, Message: "Payment already recorded." });

    const orderRow = await this.billingPlan.getPendingOrder(orgUID, orderUID);
    if (!orderRow) throw new CiValidationError("Order not found.");

    const { paymentMode, bankRrn } = await this.razorpay.fetchPaymentDetails(dto.razorpay_payment_id);
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    const plan = await this.billingOps.getSectorPlan(toInt(orderRow.SectorPlanUID));

    if (!plan) throw new CiValidationError("Plan not found for this order.");

    const { erpKnexWrite } = await import("../../config/erp-knex");

    /* Atomic guard: only mark Paid if the order is still Pending.
       Prevents double-processing when two admins confirm payment concurrently. */
    const markedPaid = await erpKnexWrite("Billing.SubscriptionOrdersTbl")
      .where({ OrderUID: orderUID, Status: "Pending" })
      .update({ Status: "Paid", IsPaid: 1, PaidOn: now, PaymentMode: paymentMode });

    if (!markedPaid) {
      /* Razorpay already captured the money but the order was processed by a concurrent call.
         Alert the team — a refund may be required for this Razorpay payment. */
      TelegramNotifier.error(
        "SubscriptionController::confirmOrderPayment::concurrentPayment",
        new Error("Order was no longer Pending at confirmation — possible duplicate payment capture"),
        { orgUID, orderUID, razorpay_payment_id: dto.razorpay_payment_id }
      );
      return ciSuccess({ ok: true, AlreadyProcessed: true });
    }

    /* Cancel all other pending orders for this org now that one is confirmed */
    await erpKnexWrite("Billing.SubscriptionOrdersTbl")
      .where({ OrgUID: orgUID, Status: "Pending" })
      .whereNot({ OrderUID: orderUID })
      .update({ Status: "Cancelled" });

    /* Activate plan in OrgSubscriptionTbl for Upgrade and Renewal orders after payment.
       Wrapped in try/catch — if activation fails the payment is already captured;
       Telegram alert fires so the team can fix it manually without losing the payment.
       Renewal passes DueDate (precomputed end date) so the cycle extends from current EndDate when renewing early. */
    const renewalType = String(orderRow.RenewalType ?? "");
    if (renewalType === "Upgrade" || renewalType === "Renewal") {
      try {
        const userUID            = toInt(session.User.UserUID);
        const precomputedEndDate = renewalType === "Renewal" ? String(orderRow.DueDate ?? "") : undefined;
        const endDate = await this.billingPlan.activatePlanFromOrder(orgUID, toInt(orderRow.SectorPlanUID), userUID, precomputedEndDate);
        await this._refreshSession(sessionKey, session, toInt(orderRow.SectorPlanUID), endDate).catch((err: unknown) =>
          TelegramNotifier.error("SubscriptionController::confirmOrderPayment::refreshSession", err, { orgUID, orderUID })
        );
        await this._bustOrgMenuCache(orgUID, session.Org.OrgToken).catch((err: unknown) =>
          TelegramNotifier.error("SubscriptionController::confirmOrderPayment::bustMenuCache", err, { orgUID, orderUID })
        );
      } catch (err) {
        TelegramNotifier.error("SubscriptionController::confirmOrderPayment::activatePlanFromOrder", err, { orgUID, orderUID });
      }
    }

    /* Fire-and-forget invoice */
    this.billingOps
      .createPaymentAndInvoice(orgUID, orderUID, plan, String(orderRow.RenewalType ?? "Renewal"), dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature, paymentMode, now, bankRrn)
      .catch((err: unknown) => TelegramNotifier.error("SubscriptionController::confirmOrderPayment", err, { orgUID, orderUID }));

    return ciSuccess({ ok: true });
  }

  /* ── Dashboard data endpoints (browser-facing, CiJwtGuard) ── */

  /**
   * Current org subscription row — called from subscription dashboard on page load.
   * @returns Subscription row or null
   */
  @Get("myPlan")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Current org subscription details (dashboard)" })
  async getMyPlan(@Req() req: Request) {
    const { session } = await this._loadSession(req);
    const row = await this.billingPlan.getOrgSubscription(toInt(session.Org.OrgUID));
    return ciSuccess({ Data: row ?? null });
  }

  /**
   * Billing order history for the current org.
   * @returns Last 10 orders with invoice info
   */
  @Get("myOrders")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Org billing order history (dashboard)" })
  async getMyOrders(@Req() req: Request) {
    const { session } = await this._loadSession(req);
    const rows = await this.billingPlan.getOrderHistory(toInt(session.Org.OrgUID), 10);
    return ciSuccess({ Data: rows });
  }

  /**
   * Available subscription plans for the current org's sector.
   * @returns Plan list for the Change Plan modal dropdown
   */
  @Get("myPlans")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Available plans for change-plan modal (dashboard)" })
  async getMyPlans(@Req() req: Request) {
    const { session } = await this._loadSession(req);
    const rows = await this.billingPlan.getAvailablePlans(toInt(session.Org.OrgUID));
    return ciSuccess({ Data: rows });
  }

  private async _loadSession(req: Request): Promise<{ session: ErpSessionPayload; sessionKey: string }> {
    const claims = (req as Request & { jwtClaims?: { key?: string } }).jwtClaims;
    const sessionKey = claims?.key ?? "";
    const session = sessionKey ? await this.upstash.get<ErpSessionPayload>(sessionKey) : null;
    if (!session) throw new Error("Session not found.");
    return { session, sessionKey };
  }

  private async _refreshSession(sessionKey: string, session: ErpSessionPayload, newSectorPlanUID: number, endDate: string): Promise<void> {
    const loginExpiry = parseInt(process.env.LOGIN_EXPIRE_SECS ?? "86400", 10);
    if (sessionKey && session.Subscription) {
      session.Subscription.SectorPlanUID = newSectorPlanUID;
      if (endDate) session.Subscription.EndDate = endDate;
      session.Subscription.Status = "Active";
      await this.upstash.set(sessionKey, session, loginExpiry);

      const sessionCtx: ErpSessionContext = { key: sessionKey, token: "", data: session };
      await this.session.refreshSession(sessionCtx);
    }
  }

  /* Delete role-menus, role-submenus, and role-module-actions Redis cache entries for
     every role in the org. Called after any plan activation so the nav sidebar and
     action buttons reflect the new plan immediately on next page load, without requiring
     users to log out and back in. */
  private async _bustOrgMenuCache(orgUID: number, orgToken: string): Promise<void> {
    const { erpKnexRead } = await import("../../config/erp-knex");
    const roles = (await erpKnexRead("UserRole.RolesTbl")
      .where({ OrgUID: orgUID, IsDeleted: 0 })
      .select("RoleUID")) as Array<{ RoleUID: number }>;

    if (!roles.length) return;

    const keys: string[] = [];
    for (const role of roles) {
      const rUID = toInt(role.RoleUID);
      keys.push(
        this.redis.orgKey(`role-menus-${rUID}`, orgToken),
        this.redis.orgKey(`role-submenus-${rUID}`, orgToken),
        this.redis.orgKey(`role-module-actions-${rUID}`, orgToken),
      );
    }
    await this.upstash.del(...keys);
  }
}
