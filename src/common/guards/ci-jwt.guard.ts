import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService, TokenExpiredError } from "@nestjs/jwt";
import { Request } from "express";

/** Apply to a controller class or route handler to allow requests with an expired subscription through. */
export const AllowExpiredSub = () => SetMetadata("allowExpiredSub", true);

/**
 * Validates the JWT that the CI3 application sends on every request (Authorization: Bearer <token>).
 * Both apps share JWT_KEY, so this checks the signature (HS256), expiry (exp), and subscription
 * end date (subEnd). Routes decorated with @AllowExpiredSub() bypass the subEnd gate so that
 * billing and renewal endpoints remain reachable after a subscription expires.
 */
@Injectable()
export class CiJwtGuard implements CanActivate {
  private readonly jwt = new JwtService();
  private readonly reflector = new Reflector();

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { jwtClaims?: Record<string, unknown> }>();
    const header = req.headers.authorization?.trim() ?? "";
    const token = header.replace(/^(bearer\s+)+/i, "").trim();
    if (!token || token === header) {
      throw new UnauthorizedException("Missing token. Send it as 'Authorization: Bearer <token>'.");
    }

    try {
      req.jwtClaims = this.jwt.verify<Record<string, unknown>>(token, { secret: process.env.JWT_KEY, algorithms: ["HS256"] });
    } catch (err) {
      throw new UnauthorizedException(err instanceof TokenExpiredError ? "Token has expired." : "Invalid token.");
    }

    const subEnd = Number(req.jwtClaims?.subEnd ?? 0);
    if (subEnd > 0 && Math.floor(Date.now() / 1000) >= subEnd) {
      const allowed =
        this.reflector.getAllAndOverride<boolean>("allowExpiredSub", [
          context.getHandler(),
          context.getClass(),
        ]) ?? false;
      if (!allowed) {
        throw new HttpException(
          { message: "Your subscription has expired. Please renew your plan to continue.", subscriptionExpired: true },
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
    }

    return true;
  }
}
