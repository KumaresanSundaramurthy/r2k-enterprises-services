import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { Request } from "express";
import { AllowExpiredSub, CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess, CiValidationError } from "../../core/response/ci-response";
import { toInt } from "../../common/utils/php-compat";
import { RedisService } from "../../common/redis/redis.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { RazorpaySubscriptionService } from "../services/razorpay-subscription.service";
import { SubscriptionBillingService } from "../services/subscription-billing.service";
import { BillingPlanService } from "../services/billing-plan.service";
import { ErpSessionPayload } from "../interfaces/erp-session.interface";
import { TelegramNotifier } from "../../libraries/telegram/telegram-notifier";
import { randomBytes } from "crypto";

class CreateOrderDto {
  @Allow() sector_plan_uid!: number;
}

class ConfirmPaymentDto {
  @Allow() sector_plan_uid!: number;
  @Allow() razorpay_order_id!: string;
  @Allow() razorpay_payment_id!: string;
  @Allow() razorpay_signature!: string;
}

class PrepareCheckoutDto {
  @Allow() sector_plan_uid!: number;
}

/** Subscription renewal page AJAX endpoints — authenticated via standard JWT. */
@ApiTags("Renewal")
@ApiBearerAuth()
@Controller("api/renew")
@UseGuards(CiJwtGuard)
@AllowExpiredSub()
@UseFilters(CiExceptionFilter)
export class RenewalController {
  constructor(
    private readonly redis: RedisService,
    private readonly upstash: UpstashService,
    private readonly razorpay: RazorpaySubscriptionService,
    private readonly billingOps: SubscriptionBillingService,
    private readonly billingPlan: BillingPlanService
  ) {}

  /** Create a Razorpay order for the selected plan. */
  @Post("createOrder")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create Razorpay order for renewal — authenticated via JWT" })
  async createOrder(@Body() dto: CreateOrderDto, @Req() req: Request) {
    const orgUID = await this._getOrgUID(req);
    if (!orgUID) throw new CiValidationError("Session invalid. Please log in again.");

    const sectorPlanUID = toInt(dto.sector_plan_uid);
    if (sectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const org = await this.billingPlan.getOrgByUID(orgUID);
    if (!org) throw new CiValidationError("Organisation not found.");

    const orgName  = String(org.Name ?? "");
    const orgEmail = String(org.EmailAddress ?? "");

    const result = await this.razorpay.createOrder(orgUID, sectorPlanUID, orgName, orgEmail, 0);
    return ciSuccess({ Error: false, ...result });
  }

  /** Verify Razorpay payment and activate the renewal. */
  @Post("confirmPayment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify payment and activate subscription renewal" })
  async confirmPayment(@Body() dto: ConfirmPaymentDto, @Req() req: Request) {
    const orgUID = await this._getOrgUID(req);
    if (!orgUID) throw new CiValidationError("Session invalid. Please log in again.");

    const sectorPlanUID = toInt(dto.sector_plan_uid);
    if (sectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");
    if (!dto.razorpay_order_id || !dto.razorpay_payment_id || !dto.razorpay_signature) {
      throw new CiValidationError("Incomplete payment data. Please try again.");
    }

    const isValid = this.razorpay.verifySignature(dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature);
    if (!isValid) throw new CiValidationError("Payment verification failed. If money was deducted, please contact support.");

    const { paymentMode, bankRrn } = await this.razorpay.fetchPaymentDetails(dto.razorpay_payment_id);

    await this.billingPlan.changePlan(
      orgUID, sectorPlanUID, "Renewal", 0, 0,
      {
        paid: true, mode: paymentMode, amount: 0, discount: 0, tax: 0,
        notes: `Razorpay Order: ${dto.razorpay_order_id} | Payment: ${dto.razorpay_payment_id}`,
        paymentId: dto.razorpay_payment_id,
        gatewayOrderId: dto.razorpay_order_id,
        gatewaySignature: dto.razorpay_signature,
      }
    );

    return ciSuccess({ Error: false, Message: "Subscription activated successfully." });
  }

  /** Store a sub_pay token in Redis and return the checkout redirect URL. */
  @Post("prepareCheckout")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Store sub_pay token in Redis, return checkout redirect URL" })
  async prepareCheckout(@Body() dto: PrepareCheckoutDto, @Req() req: Request) {
    const orgUID = await this._getOrgUID(req);
    if (!orgUID) throw new CiValidationError("Session invalid. Please log in again.");

    const sectorPlanUID = toInt(dto.sector_plan_uid);
    if (sectorPlanUID <= 0) throw new CiValidationError("Please select a plan.");

    const plan = await this.billingOps.getSectorPlan(sectorPlanUID);
    if (!plan) throw new CiValidationError("Selected plan not found.");
    if (Number(plan.Price) <= 0) throw new CiValidationError("Free plan does not require payment.");

    const token  = randomBytes(16).toString("hex");
    const redisKey = `sub_pay_${orgUID}_${token}`;
    const jwtExp = Number((req as any).jwtClaims?.exp ?? 0);
    const ttl    = jwtExp > 0 ? Math.max(300, jwtExp - Math.floor(Date.now() / 1000)) : 7200;

    await this.upstash.set(redisKey, {
      org_uid:         orgUID,
      sector_plan_uid: sectorPlanUID,
      flow:            "renewal",
      back_url:        "subscription/renew",
    }, ttl);

    return ciSuccess({ Error: false, Redirect: `/billing/checkout?t=${token}` });
  }

  private async _getOrgUID(req: Request): Promise<number> {
    const claims = (req as Request & { jwtClaims?: { key?: string } }).jwtClaims;
    const sessionKey = String(claims?.key ?? "");
    if (!sessionKey) return 0;
    try {
      const session = await this.upstash.get<ErpSessionPayload>(sessionKey);
      return toInt(session?.Org?.OrgUID ?? 0);
    } catch (err) {
      TelegramNotifier.error("RenewalController::_getOrgUID", err, {});
      return 0;
    }
  }
}
