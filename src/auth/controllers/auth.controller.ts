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
import { UpstashService } from "../../common/redis/upstash.service";
import { getRequestMeta } from "../utils/device-info";
import { clearSessionCookie, readSessionToken, setSessionCookie } from "../utils/session-cookie";

@ApiTags("Auth")
@Controller("api/auth")
export class AuthController {
  constructor(
    private readonly loginService: LoginService,
    private readonly sessionService: SessionService,
    private readonly tokens: AuthTokenService,
    private readonly upstash: UpstashService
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
      "the shared session cookie) and nextStep: DASHBOARD, SUBSCRIBE, RENEW or ONBOARDING. If the " +
      "password is older than 180 days, nextStep is FORCE_PASSWORD_CHANGE with a changeToken and no session.",
  })
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.loginService.login(dto, getRequestMeta(req));
    if (result.token && result.expiresIn) {
      setSessionCookie(res, result.token, result.expiresIn);
    }
    return result;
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
    return result;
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
    return { message: "Logged out." };
  }

  /* Mobile clients (R2K Warehouse app) authenticate with the Bearer token only and need the
     session summary the web app gets server-side from JwtData. Read-only view of the Redis
     session payload the guard has just validated. */
  @Get("session")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ErpSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Current session context: user, org, role and general settings" })
  async session(@ErpSession() session: ErpSessionContext) {
    const d = session.data;
    const roleUID = Number(d.User?.RoleUID ?? 0);
    const orgToken = String(d.Org?.OrgToken ?? "");
    const [roleMenus, roleSubMenus, roleTabs, roleActions] =
      roleUID > 0 && orgToken
        ? await Promise.all([
            this.upstash.get<unknown[]>(this.upstash.orgKey(`role-menus-${roleUID}`, orgToken)).catch(() => null),
            this.upstash.get<unknown[]>(this.upstash.orgKey(`role-submenus-${roleUID}`, orgToken)).catch(() => null),
            this.upstash.get<Record<string, Record<string, number>>>(this.upstash.orgKey(`role-tabs-${roleUID}`, orgToken)).catch(() => null),
            this.upstash.get<Record<string, Array<{ code: string; label: string; enabled: number }>>>(
              this.upstash.orgKey(`role-module-actions-${roleUID}`, orgToken)
            ).catch(() => null),
          ])
        : [null, null, null, null];

    return {
      Error: false,
      User: {
        UserUID: Number(d.User?.UserUID ?? 0),
        RoleUID: roleUID,
        UserName: d.User?.UserName ?? "",
        FullName: `${d.User?.FirstName ?? ""} ${d.User?.LastName ?? ""}`.trim(),
        EmailAddress: d.User?.EmailAddress ?? "",
        RoleName: d.User?.RoleName ?? "",
      },
      Org: {
        OrgUID: Number(d.Org?.OrgUID ?? 0),
        OrgName: d.Org?.OrgName ?? "",
        OrgToken: orgToken,
        BranchUID: Number((d.Org as Record<string, unknown>)?.BranchUID ?? 1),
        BranchName: String((d.Org as Record<string, unknown>)?.BranchName ?? "Main"),
      },
      Subscription: d.Subscription
        ? {
            PlanName: String((d.Subscription as Record<string, unknown>).PlanName ?? ""),
            Status: String((d.Subscription as Record<string, unknown>).Status ?? ""),
            EndDate: String((d.Subscription as Record<string, unknown>).EndDate ?? ""),
          }
        : null,
      GenSettings: d.GenSettings ?? {},
      RoleMenus: roleMenus ?? [],
      RoleSubMenus: roleSubMenus ?? [],
      RoleTabs: roleTabs ?? {},
      RoleActions: roleActions ?? {},
    };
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

  /* Activity-based session slide (CI3's footer interceptor and /app/cache/extend both call this):
     re-issues the session JWT for its original window length and extends the Redis session key
     plus every sign-in cache key to match, so an actively-saved session never expires early. */
  @Post("login/refresh")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ErpSessionGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Slide the session expiry to the full login window and return a re-signed JWT" })
  async slideSession(@ErpSession() session: ErpSessionContext, @Res({ passthrough: true }) res: Response) {
    const claims = this.tokens.verifySession(session.token);
    const window = claims.exp && claims.iat ? claims.exp - claims.iat
      : session.data.User?.SessionChannel === "APP" ? this.tokens.mobileTtlSeconds : this.tokens.sessionTtlSeconds;
    const { token, expiresIn } = this.tokens.extendSession(session.key, claims.subEnd ?? 0, window);
    await this.upstash.expire(session.key, expiresIn);

    const userUID = Number(session.data.User?.UserUID ?? 0);
    const orgToken = String(session.data.Org?.OrgToken ?? session.data.User?.OrgToken ?? "");
    if (userUID > 0) {
      const channel = session.data.User?.SessionChannel === "APP" ? "APP" : "WEB";
      await this.upstash.expire(this.upstash.activeSessionKey(userUID, channel), expiresIn);
      for (const type of ["menus", "submenus", "modules", "userinfo"]) {
        await this.upstash.expire(this.upstash.userKey(type, userUID, orgToken, channel), expiresIn);
      }
    }

    setSessionCookie(res, token, expiresIn);
    return { token, expiresIn };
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

    const session = await this.upstash.get<ErpSessionPayload>(sessionKey);
    if (!session?.User) return { ok: false };

    const remainingTtl = await this.upstash.ttl(sessionKey);
    await this.sessionService.refreshSession({ key: sessionKey, token: "", data: session });

    /* Stamp PermsSeenAt on the freshly-rebuilt session so the browser's ping stops showing the banner. */
    const rebuilt = await this.upstash.get<ErpSessionPayload>(sessionKey);
    if (rebuilt) {
      rebuilt.User.PermsSeenAt = permsDirtyAt;
      const fallbackTtl = rebuilt.User.SessionChannel === "APP" ? this.tokens.mobileTtlSeconds : this.tokens.sessionTtlSeconds;
      await this.upstash.set(sessionKey, rebuilt, remainingTtl > 0 ? remainingTtl : fallbackTtl);
    }

    return { ok: true };
  }
}
