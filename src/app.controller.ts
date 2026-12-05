import { Controller, Get, Header, Req } from "@nestjs/common";
import { ApiExcludeController, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { AuthTokenService } from "./auth/services/auth-token.service";
import { RedisService } from "./common/redis/redis.service";
import { ErpSessionPayload } from "./auth/interfaces/erp-session.interface";

@ApiExcludeController()
@Controller()
export class AppController {
  @Get()
  root() {
    return {
      message: "Welcome to r2k-enterprises-services API",
      docs: "/api-docs",
      health: "/health",
    };
  }

  @Get("health")
  health() {
    return { status: "ok" };
  }
}

/* CI3's Ping::check — internet_monitor.js times this call to detect offline / slow connections.
 * Also returns perms_dirty_at so the JS can show a "permissions updated, refresh now" banner
 * when the admin has changed this user's role permissions while they are on the same page. */
@ApiTags("Ping")
@Controller("api/ping")
export class PingController {
  constructor(
    private readonly tokens: AuthTokenService,
    private readonly redis: RedisService
  ) {}

  @Get("check")
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "Connection check: { status, timestamp, perms_dirty_at } (Unix seconds)" })
  async check(@Req() req: Request) {
    const base = { status: "ok", timestamp: Math.floor(Date.now() / 1000), perms_dirty_at: 0 };

    /* Decode the session JWT to find the role UID and org token without enforcing expiry.
     * On 401 the front-end still gets a valid ping response — only perms_dirty_at stays 0. */
    const header = (req.headers.authorization ?? "").trim();
    const jwtStr = header.replace(/^bearer\s+/i, "").trim();
    if (!jwtStr || jwtStr === header) return base;

    let sessionKey: string | null = null;
    try {
      sessionKey = this.tokens.verifySession(jwtStr).key;
    } catch {
      sessionKey = this.tokens.decodeSessionKey(jwtStr);
    }
    if (!sessionKey) return base;

    const session = await this.redis.get<ErpSessionPayload>(sessionKey);
    if (!session?.User) return base;

    const roleUID  = Number(session.User.RoleUID ?? 0);
    const orgToken = String(session.Org.OrgToken ?? "");
    if (!roleUID || !orgToken) return base;

    const dirtyKey = this.redis.orgKey(`role-perms-dirty-${roleUID}`, orgToken);
    const dirtyTs  = await this.redis.get<number>(dirtyKey);
    return { ...base, perms_dirty_at: dirtyTs ?? 0 };
  }
}
