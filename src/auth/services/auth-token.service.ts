import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ErpJwtClaims } from "../interfaces/erp-session.interface";

export type ShortLivedPurpose = "login_step2" | "force_password_change" | "oauth_state";

interface ShortLivedClaims {
  purpose: ShortLivedPurpose;
  uid?: number;
  nonce?: string;
  src?: string;
  hint?: string;
}

/**
 * Signs the session JWT exactly like CI3's Login_model::setJwtToken (HS256 with JWT_KEY,
 * claims key/iss/iat/nbf/exp) so a token issued by either app is accepted by the other.
 * Short-lived step tokens replace CI3's PHP-session state between login steps.
 */
@Injectable()
export class AuthTokenService {
  constructor(private readonly jwtService: JwtService) {}

  get sessionTtlSeconds(): number {
    return Number(process.env.LOGIN_EXPIRE_SECS) || 43200;
  }

  /* Mobile (X-R2K-Client: app) sessions live longer — sliding per app-open via login/refresh. */
  get mobileTtlSeconds(): number {
    return Number(process.env.MOBILE_EXPIRE_SECS) || 30 * 86400;
  }

  get jwtTtlSeconds(): number {
    return this.sessionTtlSeconds;
  }

  /** TTL for signup-mode sessions — user must complete onboarding / payment before the full session is granted. */
  get signupTtlSeconds(): number {
    return Number(process.env.SIGNUP_EXPIRE_SECS) || 7200;
  }

  /* graceEndTs: Unix timestamp when the subscription grace period ends (0 = no subscription end).
     When set and within the session TTL, the JWT expires at the subscription end so the
     ExpiredException handler can route to renewal instead of login.
     maxOverride: cap maxTtl to this value (e.g. 7200 for signup mode). */
  /* Session JWT lifetime with the subscription clamp (grace-end, signup fallback) applied. */
  private sessionExpiry(graceEndTs: number, maxTtl: number): number {
    const now = Math.floor(Date.now() / 1000);
    const remaining = graceEndTs > now ? graceEndTs - now : 0;
    /* Fully expired (past grace period): allow only SIGNUP_EXPIRE_SECS — user can only make a payment. */
    const isFullyExpired = graceEndTs > 0 && graceEndTs <= now;
    /* When subscription expires within the normal session window, extend the JWT by SIGNUP_EXPIRE_SECS
       so the user still has a live session after grace ends to reach the payment page and complete renewal. */
    return remaining > 0 && remaining < maxTtl
      ? remaining + this.signupTtlSeconds
      : isFullyExpired ? this.signupTtlSeconds : maxTtl;
  }

  signSession(redisKey: string, graceEndTs = 0, maxOverride?: number): string {
    const expiresIn = this.sessionExpiry(graceEndTs, maxOverride ?? this.jwtTtlSeconds);
    return this.jwtService.sign(
      { key: redisKey, iss: process.env.HTTP_HOST || "", subEnd: graceEndTs },
      { expiresIn, notBefore: 0 }
    );
  }

  // Re-issue a session token for an activity slide: same window length as at issue time.
  extendSession(redisKey: string, graceEndTs: number, windowSeconds: number): { token: string; expiresIn: number } {
    const expiresIn = this.sessionExpiry(graceEndTs, Math.max(60, windowSeconds || this.jwtTtlSeconds));
    const token = this.jwtService.sign(
      { key: redisKey, iss: process.env.HTTP_HOST || "", subEnd: graceEndTs },
      { expiresIn, notBefore: 0 }
    );
    return { token, expiresIn };
  }

  verifySession(token: string): ErpJwtClaims {
    const claims = this.jwtService.verify<ErpJwtClaims>(token, { algorithms: ["HS256"] });
    if (!claims.key) {
      throw new UnauthorizedException("Invalid session. Please sign in again.");
    }
    return claims;
  }

  /* Verifies signature but ignores expiry — used only for logout cleanup so an expired token still deletes its Redis keys. */
  decodeSessionKey(token: string): string | null {
    try {
      const claims = this.jwtService.verify<ErpJwtClaims>(token, { algorithms: ["HS256"], ignoreExpiration: true });
      return claims.key ?? null;
    } catch {
      return null;
    }
  }

  signShortLived(claims: ShortLivedClaims, ttlSeconds: number): string {
    return this.jwtService.sign(claims, { expiresIn: ttlSeconds });
  }

  verifyShortLived(token: string, purpose: ShortLivedPurpose, expiredMessage: string): ShortLivedClaims {
    try {
      const claims = this.jwtService.verify<ShortLivedClaims>(token, { algorithms: ["HS256"] });
      if (claims.purpose !== purpose) throw new Error("Wrong token purpose");
      return claims;
    } catch {
      throw new UnauthorizedException(expiredMessage);
    }
  }

  /* Verifies a JWT was signed with JWT_KEY — used by the automatic reminders cron endpoint. */
  verifyCronToken(token: string): boolean {
    try {
      this.jwtService.verify(token, { algorithms: ["HS256"], ignoreExpiration: true });
      return true;
    } catch {
      return false;
    }
  }

  /** Verifies the shared PUBLIC_SERVICE_TOKEN created by CI3's gen_public_token.php. */
  verifyPublicServiceToken(token: string): boolean {
    try {
      const claims = this.jwtService.verify<{ key?: unknown; iss?: unknown }>(token, {
        algorithms: ["HS256"],
        ignoreExpiration: true,
      });
      return claims.key === "r2k-public-service-0" || claims.iss === "r2k-public";
    } catch {
      return false;
    }
  }
}
