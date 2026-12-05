import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { randomUUID } from "crypto";
import { ErpJwtClaims, ErpRefreshClaims } from "../interfaces/erp-session.interface";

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

  /* Full session duration — Redis TTL and refresh token TTL. */
  get sessionTtlSeconds(): number {
    return Number(process.env.LOGIN_EXPIRE_SECS) || 7200;
  }

  get jwtTtlSeconds(): number {
    return this.sessionTtlSeconds;
  }

  signSession(redisKey: string): string {
    return this.jwtService.sign(
      { key: redisKey, iss: process.env.HTTP_HOST || "" },
      { expiresIn: this.jwtTtlSeconds, notBefore: 0 }
    );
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

  signRefreshToken(key: string, orgUID: number, userUID: number): { token: string; jti: string } {
    const jti = randomUUID();
    const token = this.jwtService.sign(
      { type: "refresh", key, orgUID, userUID, jti, iss: process.env.HTTP_HOST || "" },
      { expiresIn: this.sessionTtlSeconds }
    );
    return { token, jti };
  }

  verifyRefreshToken(token: string): ErpRefreshClaims {
    try {
      const claims = this.jwtService.verify<ErpRefreshClaims>(token, { algorithms: ["HS256"] });
      if (claims.type !== "refresh" || !claims.key || !claims.jti) {
        throw new UnauthorizedException("Invalid refresh token.");
      }
      return claims;
    } catch {
      throw new UnauthorizedException("Refresh token is invalid or expired. Please sign in again.");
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
}
