import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request, Response } from "express";
import { ErpSession } from "../decorators/erp-session.decorator";
import { IdentifyDto, LoginDto, SendOtpDto, VerifyOtpDto } from "../dto/login.dto";
import { ErpSessionGuard } from "../guards/erp-session.guard";
import { CiServerGuard } from "../../common/guards/ci-server.guard";
import { ErpSessionContext, ErpSessionPayload } from "../interfaces/erp-session.interface";
import { AuthTokenService } from "../services/auth-token.service";
import { LoginService } from "../services/login.service";
import { SessionService } from "../services/session.service";
import { RedisService } from "../../common/redis/redis.service";
import { getRequestMeta } from "../utils/device-info";
import { clearRefreshCookie, clearSessionCookie, readRefreshToken, readSessionToken, setRefreshCookie, setSessionCookie } from "../utils/session-cookie";

@ApiTags("Auth")
@Controller("api/auth")
export class AuthController {
  constructor(
    private readonly loginService: LoginService,
    private readonly sessionService: SessionService,
    private readonly tokens: AuthTokenService,
    private readonly redis: RedisService
  ) {}

  @Get("login/config")
  @ApiOperation({
    summary: "Login page settings (no sign-in needed)",
    description: "orgLogo (CDN URL, empty when none) and twoStepLogin, from the first active organisation — as CI3's login page reads them.",
  })
  loginConfig() {
    return this.loginService.loginConfig();
  }

  @Post("login/identify")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Login step 1 — check a username or email",
    description:
      "Validates that the account exists and can sign in (not locked, not Google-only, password set, portal access " +
      "not expired, organisation email verified). Returns the display name and a 5-minute loginToken for step 2.",
  })
  identify(@Body() dto: IdentifyDto) {
    return this.loginService.identify(dto.identifier);
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Login step 2 — password",
    description:
      "Send loginToken (from step 1) or identifier, plus password. On success returns the session token (also set as " +
      "the shared session cookie) and nextStep: DASHBOARD, SUBSCRIBE, RENEW (with renewToken) or ONBOARDING. If the " +
      "password is older than 180 days, nextStep is FORCE_PASSWORD_CHANGE with a changeToken and no session.",
  })
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.loginService.login(dto, getRequestMeta(req));
    if (result.token && result.expiresIn) {
      setSessionCookie(res, result.token, result.expiresIn);
    }
    if (result.refreshToken) {
      setRefreshCookie(res, result.refreshToken, this.tokens.sessionTtlSeconds);
    }
    const { refreshToken: _rt, ...safeResult } = result;
    return safeResult;
  }

  @Post("login/send-otp")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login step 2 (OTP) — send a 6-digit OTP to the user's registered email" })
  sendOtp(@Body() dto: SendOtpDto) {
    return this.loginService.sendLoginOtp(dto.loginToken);
  }

  @Post("login/verify-otp")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Login step 2 (OTP) — verify the OTP and return a session" })
  async verifyOtp(@Body() dto: VerifyOtpDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.loginService.verifyLoginOtp(dto.loginToken, dto.otp, getRequestMeta(req));
    if (result.token && result.expiresIn) {
      setSessionCookie(res, result.token, result.expiresIn);
    }
    if (result.refreshToken) {
      setRefreshCookie(res, result.refreshToken, this.tokens.sessionTtlSeconds);
    }
    const { refreshToken: _rt, ...safeResult } = result;
    return safeResult;
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Log out — ends the session and clears its caches" })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = readSessionToken(req);
    if (token) {
      /* Try strict verify first; fall back to expiry-ignored decode so an expired JWT still cleans up Redis. */
      let key: string | null = null;
      try {
        key = this.tokens.verifySession(token).key;
      } catch {
        key = this.tokens.decodeSessionKey(token);
      }
      if (key) await this.sessionService.destroySession(key).catch(() => undefined);
    }
    clearSessionCookie(res);
    clearRefreshCookie(res);
    return { message: "Logged out." };
  }

  @Post("login/refresh")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Token refresh — issue new short-lived JWT from a valid refresh token",
    description:
      "Reads the HttpOnly refresh cookie, validates it against the Upstash session hash, and issues a new " +
      "short-lived JWT (and rotated refresh token). Call this when a services request returns 401 tokenExpired.",
  })
  async tokenRefresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = readRefreshToken(req);
    if (!refreshToken) {
      return { error: true, message: "No refresh token. Please sign in again.", sessionExpired: true };
    }
    const tokens = await this.sessionService.refreshTokens(refreshToken);
    setSessionCookie(res, tokens.token, this.tokens.jwtTtlSeconds);
    setRefreshCookie(res, tokens.refreshToken, this.tokens.sessionTtlSeconds);
    return { ok: true, token: tokens.token };
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ErpSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Refresh menus, permissions and session data",
    description: "Re-reads the role's menus and permissions and the user/org details after an admin changes them.",
  })
  async refresh(@ErpSession() session: ErpSessionContext) {
    await this.sessionService.refreshSession(session);
    return { message: "Cache refreshed successfully. Changes will reflect on next page load." };
  }

  @Post("refreshAppCache")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ErpSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Rebuild app cache — menus, permissions, user info, org info",
    description: "Called by CI3 pages (Roles, General Settings) after permission or settings changes. Re-reads role menus, sub-menus, module details, permissions map and user info from DB, writes them back to Redis, and refreshes the session payload.",
  })
  async refreshAppCache(@ErpSession() session: ErpSessionContext) {
    await this.sessionService.refreshSession(session);
    return { Error: false, Message: "Cache refreshed successfully. Changes will reflect on next page load." };
  }

  /* Middleware.php calls this on page navigation when role-perms-dirty-{roleUID} is newer than PermsSeenAt in the session.
   * Rebuilds the session (menus, submenus, permissions) and stamps PermsSeenAt so this user is marked up-to-date. */
  @Post("rebuildMenus")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CiServerGuard)
  @ApiOperation({ summary: "CI3 Middleware: rebuild session menus after role permissions changed" })
  async rebuildMenus(@Body() body: { sessionKey: string; permsDirtyAt: number }) {
    const { sessionKey, permsDirtyAt } = body;
    if (!sessionKey) return { ok: false };

    const session = await this.redis.get<ErpSessionPayload>(sessionKey);
    if (!session?.User) return { ok: false };

    const remainingTtl = await this.redis.ttl(sessionKey);
    await this.sessionService.refreshSession({ key: sessionKey, token: "", data: session });

    /* Stamp PermsSeenAt on the freshly-rebuilt session so the browser's ping stops showing the banner. */
    const rebuilt = await this.redis.get<ErpSessionPayload>(sessionKey);
    if (rebuilt) {
      rebuilt.User.PermsSeenAt = permsDirtyAt;
      await this.redis.set(sessionKey, rebuilt, remainingTtl > 0 ? remainingTtl : this.tokens.sessionTtlSeconds);
    }

    return { ok: true };
  }
}
