import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { Request } from "express";
import { AllowExpiredSub, CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { CiServerGuard } from "../../common/guards/ci-server.guard";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { toInt } from "../../common/utils/php-compat";
import { RazorpaySubscriptionService } from "../services/razorpay-subscription.service";
import { SubscriptionCheckoutService } from "../services/subscription-checkout.service";
import { ErpSessionPayload } from "../interfaces/erp-session.interface";
import { RedisService } from "../../common/redis/redis.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { AuthTokenService } from "../services/auth-token.service";
import { SessionService } from "../services/session.service";

class CreateSubscriptionOrderDto {
  @Allow() orgId!: number;
  @Allow() userId!: number;
  @Allow() sectorPlanUID!: number;
}

class ConfirmSubscriptionPaymentDto {
  @Allow() orgId!: number;
  @Allow() userId!: number;
  @Allow() sectorPlanUID!: number;
  @Allow() token!: string;
  @Allow() razorpayOrderId!: string;
  @Allow() razorpayPaymentId!: string;
  @Allow() razorpaySignature!: string;
}

class ReissueJwtDto {
  @Allow() sessionKey!: string;
}

/**
 * Browser-direct billing checkout endpoints — called from the billingcheckout view JS with
 * the ERP JWT (Authorization: Bearer <token>), injected by $.ajaxPrefilter in footer_script.php.
 */
@ApiTags("Billing (checkout)")
@ApiBearerAuth()
@Controller("api/billing")
@AllowExpiredSub()
@UseFilters(CiExceptionFilter)
export class CiCheckoutController {
  constructor(
    private readonly razorpay: RazorpaySubscriptionService,
    private readonly checkout: SubscriptionCheckoutService,
    private readonly redis: RedisService,
    private readonly upstash: UpstashService,
    private readonly tokens: AuthTokenService,
    private readonly sessionService: SessionService
  ) {}

  @Post("createSubscriptionOrder")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CiJwtGuard)
  @ApiOperation({ summary: "Create a Razorpay order for a subscription plan — returns order details for the Razorpay checkout widget" })
  async createSubscriptionOrder(@Body() dto: CreateSubscriptionOrderDto, @Req() req: Request) {
    const session = await this._readSession(req);
    const orgName = String(session?.Org?.OrgName ?? "");
    const orgEmail = String(session?.User?.EmailAddress ?? "");

    const result = await this.razorpay.createOrder(toInt(dto.orgId), toInt(dto.sectorPlanUID), orgName, orgEmail, toInt(dto.userId));
    return ciSuccess(result);
  }

  @Post("confirmSubscriptionPayment")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CiJwtGuard)
  @ApiOperation({ summary: "Verify Razorpay signature, activate subscription, refresh session, and return redirect URL" })
  async confirmSubscriptionPayment(@Body() dto: ConfirmSubscriptionPaymentDto, @Req() req: Request) {
    const result = await this.checkout.confirmPayment({
      orgUID: toInt(dto.orgId),
      sectorPlanUID: toInt(dto.sectorPlanUID),
      userUID: toInt(dto.userId),
      token: dto.token ?? "",
      razorpayOrderId: dto.razorpayOrderId ?? "",
      razorpayPaymentId: dto.razorpayPaymentId ?? "",
      razorpaySignature: dto.razorpaySignature ?? "",
      req,
    });
    return ciSuccess(result);
  }

  /* ── Server-to-server: CI3 calls this after payment to get a fresh JWT ── */
  @Post("reissueJwt")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CiServerGuard)
  @ApiOperation({ summary: "Issue a fresh session JWT for an existing Redis session key — called by CI3 after a successful subscription payment" })
  async reissueJwt(@Body() dto: ReissueJwtDto) {
    const sessionKey = (dto.sessionKey ?? "").trim();
    if (!sessionKey) return ciSuccess({ token: "", ttlSeconds: 0 });

    const session = await this.upstash.get<ErpSessionPayload>(sessionKey);
    if (!session) return ciSuccess({ token: "", ttlSeconds: 0 });

    /* Rebuild the session from DB (picks up the new Active subscription status)
       and extend TTL to the full 12 h — payment has cleared the expiry. */
    await this.sessionService.refreshSession({ key: sessionKey, token: "", data: session }, true);

    const fullTtl  = this.tokens.sessionTtlSeconds;
    const freshToken = this.tokens.signSession(sessionKey, 0);
    return ciSuccess({ token: freshToken, ttlSeconds: fullTtl });
  }

  private async _readSession(req: Request): Promise<ErpSessionPayload | null> {
    const claims = (req as Request & { jwtClaims?: { key?: string } }).jwtClaims;
    if (!claims?.key) return null;
    return this.upstash.get<ErpSessionPayload>(claims.key);
  }
}
