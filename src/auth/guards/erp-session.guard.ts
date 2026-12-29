import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request } from "express";
import { TokenExpiredError } from "@nestjs/jwt";
import { UpstashService } from "../../common/redis/upstash.service";
import { parseDateTime, toInt } from "../../common/utils/php-compat";
import { ErpSessionContext, ErpSessionPayload } from "../interfaces/erp-session.interface";
import { ErpUserRepository } from "../repositories/erp-user.repository";
import { AuthTokenService } from "../services/auth-token.service";
import { readSessionToken } from "../utils/session-cookie";

export type SessionGate = "expiredSubscription" | "pendingPayment" | "onboarding";

const ALLOWED_GATES_KEY = "erpAllowedSessionGates";

// Lets a route through specific CI3 middleware gates (e.g. onboarding must work before payment).
export const AllowSessionGates = (...gates: SessionGate[]) => SetMetadata(ALLOWED_GATES_KEY, gates);

export type ErpRequest = Request & { erpSession?: ErpSessionContext };

const sessionExpired = (message = "Your session has expired. Please sign in to continue.") =>
  new UnauthorizedException({ message, sessionExpired: true });

/**
 * Port of CI3's Middleware::validateJWT: JWT → Redis session → single-session check →
 * subscription / payment / onboarding gates. Accepts sessions created by either app.
 */
@Injectable()
export class ErpSessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AuthTokenService,
    private readonly upstash: UpstashService,
    private readonly userRepository: ErpUserRepository
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ErpRequest>();
    const token = readSessionToken(req);
    if (!token) throw sessionExpired();

    let key: string;
    try {
      key = this.tokens.verifySession(token).key;
    } catch (err) {
      if (err instanceof TokenExpiredError) {
        throw new UnauthorizedException({ message: "Your session token has expired. Please refresh.", tokenExpired: true });
      }
      throw sessionExpired("Invalid session. Please sign in again.");
    }

    const data = await this.upstash.get<ErpSessionPayload>(key);
    if (!data || !data.User) throw sessionExpired();

    await this.assertActiveSession(key, data);

    const allowed = this.reflector.getAllAndOverride<SessionGate[]>(ALLOWED_GATES_KEY, [context.getHandler(), context.getClass()]) ?? [];
    this.assertGates(data, allowed);

    req.erpSession = { key, token, data };
    return true;
  }

  // Single-session enforcement, per client channel: a newer WEB login replaces the web slot, a
  // newer APP login replaces only the app slot — the two channels never terminate each other.
  private async assertActiveSession(key: string, data: ErpSessionPayload): Promise<void> {
    const storedToken = data.User.SessionToken;
    const userUID = toInt(data.User.UserUID);
    if (!storedToken || !userUID) return;

    const channel = data.User.SessionChannel === "APP" ? "APP" : "WEB";
    const slotKey = this.upstash.activeSessionKey(userUID, channel);
    const activeToken = await this.upstash.get<string>(slotKey);

    if (activeToken === null) {
      if (channel === "APP") {
        // App slot gone — revoked (password change / new phone login) or expired. Never
        // self-heal: a days-long session must stay revocable. Force re-login.
        await this.upstash.del(key);
        throw sessionExpired("Your mobile session ended. Please sign in again.");
      }
      // WEB: identical to the historical behaviour — fall back to the DB column.
      const dbToken = await this.userRepository.getCurrentSessionToken(userUID);
      if (dbToken !== storedToken) {
        await this.upstash.del(key);
        throw sessionExpired(
          "Your session has been terminated because your account was logged in from another device or browser."
        );
      }
      return;
    }

    if (activeToken !== storedToken) {
      await this.upstash.del(key);
      throw sessionExpired(
        "Your session has been terminated because your account was logged in from another device or browser."
      );
    }
  }

  private assertGates(data: ErpSessionPayload, allowed: SessionGate[]): void {
    const sub = data.Subscription;
    if (!sub) return;

    const end = parseDateTime(sub.EndDate);
    const graceEnd = end ? end.getTime() + toInt(sub.GracePeriodDays ?? 7) * 86400 * 1000 : 0;
    const isExpired = (end !== null && Date.now() > graceEnd) || ["Expired", "Cancelled", "Suspended"].includes(sub.Status ?? "");
    if (isExpired && !allowed.includes("expiredSubscription")) {
      throw new HttpException(
        { message: "Your subscription has expired. Please renew your plan to continue.", subscriptionExpired: true },
        HttpStatus.PAYMENT_REQUIRED
      );
    }

    if (sub.Status !== "PendingPayment") return;
    // Onboarding applies only while payment is pending (initial signup state)
    if (toInt(data.Org?.IsOnboardingComplete ?? 1) === 0 && !allowed.includes("onboarding")) {
      throw new ForbiddenException({ message: "Please complete your organisation setup first.", onboardingRequired: true });
    }
    if (!allowed.includes("pendingPayment")) {
      throw new HttpException(
        { message: "Please complete your subscription payment to continue.", paymentPending: true },
        HttpStatus.PAYMENT_REQUIRED
      );
    }
  }
}
