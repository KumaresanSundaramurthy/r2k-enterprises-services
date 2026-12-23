import { Controller, Get, Header, Req } from "@nestjs/common";
import { ApiExcludeController, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { AuthTokenService } from "./auth/services/auth-token.service";
import { RedisService } from "./common/redis/redis.service";
import { UpstashService } from "./common/redis/upstash.service";
import { ErpSessionPayload } from "./auth/interfaces/erp-session.interface";
import { NotificationService } from "./libraries/notification/notification.service";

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

/* Heartbeat — internet_monitor.js times this call to detect offline / slow connections.
 * Also returns perms_dirty_at and notif_count so the JS can update the UI without extra calls. */
@ApiTags("Heartbeat")
@Controller("api/heartbeat")
export class PingController {
  constructor(
    private readonly tokens: AuthTokenService,
    private readonly redis: RedisService,
    private readonly upstash: UpstashService,
    private readonly notifications: NotificationService
  ) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @Header("Content-Type", "application/json")
  @ApiOperation({ summary: "Heartbeat: { status, timestamp, perms_dirty_at, notif_count }" })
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

    const session = await this.upstash.get<ErpSessionPayload>(sessionKey);
    if (!session?.User) return base;

    const roleUID  = Number(session.User.RoleUID ?? 0);
    const orgToken = String(session.Org.OrgToken ?? "");
    if (!roleUID || !orgToken) return base;

    const dirtyKey = this.redis.orgKey(`role-perms-dirty-${roleUID}`, orgToken);
    const dirtyTs  = await this.upstash.get<number>(dirtyKey);

    const orgUID  = Number(session.Org.OrgUID ?? 0);
    const userUID = Number(session.User.UserUID ?? 0);
    const notifCount = (orgUID && userUID)
      ? await this.notifications.getUnreadCount(orgUID, userUID).catch(() => 0)
      : 0;

    return { ...base, perms_dirty_at: dirtyTs ?? 0, notif_count: notifCount };
  }
}
