import { Injectable, Logger } from "@nestjs/common";
import { TelegramNotifier } from "../../libraries/telegram/telegram-notifier";
import { randomBytes, randomUUID } from "crypto";
import { UpstashService } from "../../common/redis/upstash.service";
import { nowDateTime, parseDateTime, toInt } from "../../common/utils/php-compat";
import { ErpUserRow } from "../interfaces/erp-user.interface";
import { ErpSessionContext, ErpSessionPayload } from "../interfaces/erp-session.interface";
import { DbRow, SessionDataRepository } from "../repositories/session-data.repository";
import { ErpUserRepository } from "../repositories/erp-user.repository";
import { SecurityRepository } from "../repositories/security.repository";
import { RequestMeta } from "../utils/device-info";
import { AuthTokenService } from "./auth-token.service";

interface BuiltSession {
  payload: ErpSessionPayload;
  menus: DbRow[];
  subMenus: DbRow[];
  modules: DbRow[];
}

export interface CreatedSession {
  token: string;
  expiresIn: number;
  redisKey: string;
}


const USER_CACHE_TYPES = ["menus", "submenus", "modules", "settings", "userinfo"];

/**
 * Builds and stores ERP sessions in the same Redis layout as CI3 (Login_model + Redisservice),
 * so a user logged in through this API is also logged in on the CI3 app and vice versa.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly upstash: UpstashService,
    private readonly sessionData: SessionDataRepository,
    private readonly userRepository: ErpUserRepository,
    private readonly securityRepository: SecurityRepository,
    private readonly tokens: AuthTokenService
  ) {}

  async createSession(user: ErpUserRow, loginType: string, attemptedUsername: string, meta: RequestMeta, signupMode = false): Promise<CreatedSession> {
    const built = await this.buildSession(user);
    const userUID = toInt(user.UserUID);
    const orgToken = user.OrgToken ?? "";
    /* Channel first: web sessions live LOGIN_EXPIRE_SECS (12h), mobile app sessions MOBILE_EXPIRE_SECS (days). */
    const channel = meta.client === "app" ? "APP" : "WEB";
    const baseTtl = channel === "APP" ? this.tokens.mobileTtlSeconds : this.tokens.sessionTtlSeconds;
    /* signupMode: cap JWT + Redis TTL to SIGNUP_EXPIRE_SECS so the user is nudged to pick a plan before getting a full session. */
    const ttl = signupMode ? Math.min(baseTtl, this.tokens.signupTtlSeconds) : baseTtl;

    const auditId = await this.securityRepository
      .insertLoginAudit({
        userUID,
        orgUID: toInt(user.UserOrgUID) || null,
        branchUID: toInt(user.BranchUID) || null,
        status: "SUCCESS",
        loginType,
        attemptedUsername,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        device: meta.device,
      })
      .catch((err) => {
        this.logger.error(`Login audit insert failed: ${(err as Error).message}`);
        return null;
      });

    // Single-session token - each channel (WEB / APP) gets its own slot so the mobile app and
    // the browser can stay signed in with the same account without terminating each other.
    // A newer login on the SAME channel still replaces the older one on that channel.
    // (channel + ttl were derived above — one source of truth.)
    const sessionToken = randomBytes(32).toString("hex");
    built.payload.User.auditId = auditId ?? 0;
    built.payload.User.SessionToken = sessionToken;
    built.payload.User.SessionChannel = channel;

    const redisKey = `${randomUUID()}-${userUID}`;
    await this.upstash.set(redisKey, built.payload, ttl);

    // Track this session under the role so fan-out can update PermsDirtyAt when role perms change.
    const roleUID = toInt(user.UserRoleUID);
    if (roleUID > 0) {
      const activeKey = this.upstash.orgKey(`role-active-sessions-${roleUID}`, orgToken);
      await this.upstash.sadd(activeKey, redisKey).catch(() => undefined);
      await this.upstash.expire(activeKey, ttl).catch(() => undefined);
    }

    const { device } = meta;
    const deviceLabel = `${device.browser} / ${device.os} (${device.deviceType})`;
    const now = nowDateTime();
    await this.userRepository.update(userUID, channel === "WEB"
      ? {
          LastLogin: now,
          CurrentSessionToken: sessionToken,
          LastLoginOn: now,
          LastLoginIP: meta.ipAddress,
          LastLoginDevice: loginType === "WEB" ? deviceLabel : `${loginType} / ${deviceLabel}`,
        }
      // App logins must not touch CurrentSessionToken — the web single-session fallback reads it.
      : {
          LastLogin: now,
          LastLoginOn: now,
          LastLoginIP: meta.ipAddress,
          LastLoginDevice: `${loginType === "WEB" ? "APP" : loginType} / ${deviceLabel}`,
        });

    await this.upstash.set(this.upstash.activeSessionKey(userUID, channel), sessionToken, ttl);
    await this.writeUserCaches(userUID, orgToken, built, user, ttl, channel);

    /* Clamp JWT expiry to subscription grace-end so an expiring subscription is enforced. */
    const sub = built.payload.Subscription;
    let graceEndTs = 0;
    if (sub?.EndDate) {
      const end = parseDateTime(sub.EndDate);
      if (end) {
        graceEndTs = Math.floor(end.getTime() / 1000) + (sub.GracePeriodDays ?? 7) * 86400;
      }
    }
    const nowSecs = Math.floor(Date.now() / 1000);
    const token = this.tokens.signSession(redisKey, graceEndTs,
      channel === "APP" && !signupMode ? this.tokens.mobileTtlSeconds
      : signupMode ? this.tokens.signupTtlSeconds
      : undefined);
    const remaining = graceEndTs > nowSecs ? graceEndTs - nowSecs : 0;
    const isFullyExpired = graceEndTs > 0 && graceEndTs <= nowSecs;
    const expiresIn = remaining > 0 && remaining < ttl ? remaining : isFullyExpired ? this.tokens.signupTtlSeconds : ttl;
    return { token, expiresIn, redisKey };
  }

  // Globalservice::refreshUserCache — re-reads role menus, permissions and the session payload.
  async refreshSession(session: ErpSessionContext, extendToFull = false): Promise<void> {
    const userUID = toInt(session.data.User.UserUID);
    const roleUID = toInt(session.data.User.RoleUID);
    const orgToken = String(session.data.Org.OrgToken ?? "");

    await this.upstash.del(
      this.upstash.orgKey(`role-menus-${roleUID}`, orgToken),
      this.upstash.orgKey(`role-submenus-${roleUID}`, orgToken),
      this.upstash.orgKey(`role-module-actions-${roleUID}`, orgToken),
      this.upstash.orgKey(`role-tabs-${roleUID}`, orgToken)
    );

    const user = await this.userRepository.findLoginUserByUID(userUID);
    if (!user) return;

    const built = await this.buildSession(user);
    const remainingTtl = await this.upstash.ttl(session.key);
    /* extendToFull: used after payment so the session gets a full TTL instead of the leftover. */
    const channelTtl = session.data.User.SessionChannel === "APP" ? this.tokens.mobileTtlSeconds : this.tokens.sessionTtlSeconds;
    const ttl = extendToFull ? channelTtl : (remainingTtl > 0 ? remainingTtl : channelTtl);

    // Keep the single-session token, channel and audit id so the refresh does not end the session.
    // Preserve previous-login info: DB was already updated to NOW before this refresh runs.
    built.payload.User.SessionToken = session.data.User.SessionToken;
    built.payload.User.SessionChannel = session.data.User.SessionChannel ?? "WEB";
    built.payload.User.auditId = session.data.User.auditId ?? 0;
    built.payload.User.LastLoginOn = session.data.User.LastLoginOn ?? null;
    built.payload.User.LastLoginDevice = session.data.User.LastLoginDevice ?? null;
    await this.upstash.set(session.key, built.payload, ttl);
    await this.writeUserCaches(userUID, orgToken, built, user, ttl, session.data.User.SessionChannel === "APP" ? "APP" : "WEB");
    await this.upstash.del(this.upstash.orgKey("org-info", orgToken));
  }

  // Login::logout — closes the audit row, revokes the single-session token and clears user/org caches.
  async destroySession(redisKey: string): Promise<void> {
    const data = await this.upstash.get<ErpSessionPayload>(redisKey);
    if (data?.User) {
      const auditId = toInt(data.User.auditId);
      if (auditId > 0) {
        await this.securityRepository.closeLoginAudit(auditId).catch(() => undefined);
      }

      const userUID = toInt(data.User.UserUID);
      const orgToken = String(data.Org?.OrgToken ?? data.User.OrgToken ?? "");
      if (userUID > 0) {
        // Logout ends THIS session's channel slot only. WEB logout clears the web slot (and the
        // DB CurrentSessionToken fallback); an APP logout never touches the web slot — so signing
        // out on the phone leaves the browser (and vice-versa) intact.
        const channel = data.User.SessionChannel === "APP" ? "APP" : "WEB";
        await this.upstash.del(this.upstash.activeSessionKey(userUID, channel));
        if (channel === "WEB") await this.userRepository.clearSessionToken(userUID).catch(() => undefined);
        await this.upstash.del(
          ...USER_CACHE_TYPES.flatMap((type) => [
            this.upstash.userKey(type, userUID, orgToken, "WEB"),
            this.upstash.userKey(type, userUID, orgToken, "APP"),
          ])
        );
      }

      const roleUID = toInt(data.User.RoleUID);
      if (roleUID > 0) {
        const activeKey = this.upstash.orgKey(`role-active-sessions-${roleUID}`, orgToken);
        await Promise.all([
          this.upstash.del(
            this.upstash.orgKey(`role-menus-${roleUID}`, orgToken),
            this.upstash.orgKey(`role-submenus-${roleUID}`, orgToken),
            this.upstash.orgKey(`role-module-actions-${roleUID}`, orgToken),
            this.upstash.orgKey(`role-tabs-${roleUID}`, orgToken)
          ),
          this.upstash.srem(activeKey, redisKey).catch(() => undefined),
        ]);
      }
      await this.upstash.del(this.upstash.orgKey("org-users", orgToken));
    }
    await this.upstash.del(redisKey);
  }

  // Ends whatever sessions the user has on BOTH channels (after a password change or reset).
  async revokeActiveSession(userUID: number): Promise<void> {
    await this.upstash.del(
      this.upstash.activeSessionKey(userUID, "WEB"),
      this.upstash.activeSessionKey(userUID, "APP")
    );
    await this.userRepository.clearSessionToken(userUID);
  }

  private async writeUserCaches(userUID: number, orgToken: string, built: BuiltSession, user: ErpUserRow, ttl: number, channel: "WEB" | "APP" = "WEB"): Promise<void> {
    // The cached user row omits the password hash and the verification columns only this API selects.
    const { UserPassword: _password, OrgIsEmailVerified: _verified, OrgEmail: _orgEmail, ...userInfo } = user;
    const entries: Array<{ key: string; value: unknown }> = [
      { key: "menus",       value: built.menus },
      { key: "submenus",    value: built.subMenus },
      { key: "modules",     value: built.modules },
      { key: "userinfo",    value: userInfo },
    ];
    // allSettled so a single Redis failure does not block the remaining writes or fail login.
    const results = await Promise.allSettled(
      entries.map(({ key, value }) => this.upstash.set(this.upstash.userKey(key, userUID, orgToken, channel), value, ttl))
    );
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        this.logger.error(`writeUserCaches "${entries[i].key}" failed for uid=${userUID}: ${(r.reason as Error).message}`);
      }
    });
  }

  // Port of Login_model::formatJWTPayload. Menus, sub-menus and modules are cached separately, not in the payload.
  private async buildSession(user: ErpUserRow): Promise<BuiltSession> {
    const userUID = toInt(user.UserUID);
    const orgUID = toInt(user.UserOrgUID);
    const roleUID = toInt(user.UserRoleUID);
    const orgToken = user.OrgToken ?? "";
    const ttl = this.tokens.sessionTtlSeconds;

    const [menus, subMenus, modules, genSettings, prodSettings, transSettings, attachCfg, branches, subscription, orgTimezone, signatures] =
      await Promise.all([
        this.cached(this.upstash.orgKey(`role-menus-${roleUID}`, orgToken), ttl, () =>
          this.sessionData.getRoleMainMenus(roleUID, orgUID).catch((err: Error) => {
            TelegramNotifier.error("SessionService::buildSession — getRoleMainMenus DB query failed", err, { roleUID, orgUID });
            return [] as DbRow[];
          })
        ),
        this.cached(this.upstash.orgKey(`role-submenus-${roleUID}`, orgToken), ttl, () =>
          this.sessionData.getRoleSubMenus(roleUID, orgUID).catch((err: Error) => {
            TelegramNotifier.error("SessionService::buildSession — getRoleSubMenus DB query failed", err, { roleUID, orgUID });
            return [] as DbRow[];
          })
        ),
        (async () => {
          const modules = await this.sessionData.getModules().catch((err: Error) => {
            this.logger.error(`getModules DB query failed: ${err.message}`);
            return [] as DbRow[];
          });
          await this.upstash.set(this.upstash.globalKey("global-modules"), modules, 0);
          return modules;
        })(),
        this.sessionData.getOrgGeneralSettings(orgUID),
        this.sessionData.getProductSettings(orgUID).catch(() => null),
        this.loadTransactionSettings(orgUID),
        this.loadAttachmentConfig(),
        this.sessionData.getAccessibleBranches(userUID, orgUID).catch(() => []),
        this.loadOrgSubscription(orgUID),
        this.sessionData.getOrgTimezone(orgUID).catch(() => null),
        this.loadSignatures(userUID, orgUID),
        // Warm role-module-actions cache; PHP controllers read it per page. Result not used in payload.
        this.cached(this.upstash.orgKey(`role-module-actions-${roleUID}`, orgToken), ttl, () =>
          this.sessionData.getRoleModuleActionsMap(roleUID, orgUID).catch((err: Error) => {
            this.logger.error(`getRoleModuleActionsMap failed: ${err.message}`);
            return {} as Record<string, never[]>;
          })
        ),
        // Warm role-tabs cache; Products page (and future tab pages) read it to show/hide tabs.
        this.cached(this.upstash.orgKey(`role-tabs-${roleUID}`, orgToken), ttl, () =>
          this.sessionData.getRoleTabsMap(roleUID, orgUID).catch((err: Error) => {
            this.logger.error(`getRoleTabsMap failed: ${err.message}`);
            return {} as Record<string, Record<string, number>>;
          })
        ),
      ]);

    const payload: ErpSessionPayload = {
      User: {
        UserUID: user.UserUID,
        FirstName: user.UserFirstName,
        LastName: user.UserLastName,
        UserName: user.UserName,
        EmailAddress: user.UserEmailAddress,
        UserImage: user.UserImage,
        RoleUID: user.UserRoleUID,
        RoleName: user.UserRoleName,
        Timezone: user.Timezone,
        Signatures: signatures,
        OrgShortCode: user.OrgShortCode ?? "",
        OrgToken: orgToken,
        UILanguage: user.UILanguage ?? "en",
        LastLoginOn: user.LastLoginOn ?? null,
        LastLoginDevice: user.LastLoginDevice ?? null,
      },
      Org: {
        OrgUID: user.UserOrgUID ?? "",
        BranchUID: user.BranchUID,
        BranchName: user.BranchName ?? "",
        BranchCode: user.BranchCode ?? "",
        OrgCCode: user.UserOrgCCode,
        OrgCISO2: user.UserOrgCISO2,
        OrgLogo: user.UserOrgLogo,
        OrgName: user.UserOrgBrandName || user.UserOrgName || "",
        OrgEmail: user.OrgEmail ?? "",
        OrgMobile: user.UserOrgMobile ?? "",
        OrgShortCode: user.OrgShortCode ?? "",
        OrgToken: orgToken,
        StateCode: user.OrgStateCode ?? "",
        StateName: user.OrgStateName ?? "",
        SectorUID: user.SectorUID === null ? 1 : toInt(user.SectorUID),
        IsOnboardingComplete: user.IsOnboardingComplete === null ? 1 : toInt(user.IsOnboardingComplete),
        OrgTimezone: orgTimezone ?? "UTC",
        AccessibleBranches: branches,
      },
      GenSettings: genSettings,
      ProdSettings: prodSettings ?? {},
      TransSettings: transSettings,
      AttachCfg: attachCfg,
      Subscription: subscription,
    };

    const priceListCount = await this.sessionData.countActivePriceLists(orgUID).catch(() => null);
    if (priceListCount !== null) {
      await this.upstash.set(this.upstash.orgKey("has-price-lists", orgToken), priceListCount > 0, 0);
    }

    /* Embed the current dirty timestamp so CI3 Middleware can detect perm changes without an extra
       Redis call — it compares PermsDirtyAt vs PermsSeenAt from the already-loaded session. */
    const roleDirtyTs = await this.upstash.get<number>(
      this.upstash.orgKey(`role-perms-dirty-${roleUID}`, orgToken)
    ).catch(() => null) ?? 0;
    payload.User.PermsDirtyAt = roleDirtyTs;
    payload.User.PermsSeenAt  = roleDirtyTs;

    /* Embed the set of allowed controller names derived from role menus/submenus.
       CI3 Middleware reads this directly from the session, eliminating 2 Redis calls per page load. */
    const _ctrl = new Set<string>();
    for (const sm of subMenus) {
      const first = ((sm.UrlPath as string) ?? "").replace(/^\//, "").split("/")[0];
      if (first) _ctrl.add(first.toLowerCase());
    }
    for (const mm of menus) {
      if (mm.IsDirectLink && mm.DirectUrl) {
        const first = ((mm.DirectUrl as string) ?? "").replace(/^\//, "").split("/")[0];
        if (first) _ctrl.add(first.toLowerCase());
      }
    }
    payload.AllowedControllers = [..._ctrl];

    return { payload, menus, subMenus, modules };
  }

  /* Force-rebuild the global modules cache. Call this after any change to ModuleTbl. */
  async refreshGlobalModulesCache(): Promise<void> {
    await this.upstash.del(this.upstash.globalKey("global-modules"));
    await this.cached(this.upstash.globalKey("global-modules"), 0, () =>
      this.sessionData.getModules().catch((err: Error) => {
        this.logger.error(`getModules DB query failed on cache refresh: ${err.message}`);
        return [] as DbRow[];
      })
    );
  }

  /* Force-rebuild the global attachment config cache. Call this after any change to AttachmentSlotConfigTbl. */
  async refreshGlobalAttachCfgCache(): Promise<void> {
    await this.upstash.del(this.upstash.globalKey("global-attach-cfg"));
    await this.loadAttachmentConfig();
  }

  private async cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.upstash.get<T>(key);
    if (hit !== null && !(Array.isArray(hit) && hit.length === 0)) return hit;
    const value = await load();
    await this.upstash.set(key, value, ttl);
    return value;
  }

  // Settings.TransactionSettingsTbl with the defaults CI3 fills in (also used when the settings page saves)
  async loadTransactionSettings(orgUID: number): Promise<Record<string, unknown>> {
    const row: Record<string, unknown> = (await this.sessionData.getTransactionSettings(orgUID).catch(() => null)) ?? {};
    const defaults: Record<string, unknown> = {
      InvoiceCancelAction: "ask",
      InvoiceDueDays: 7,
      SalesReturnCancelAction: "ask",
      SalesReturnItemMethod: "Manual",
      TermsAndConditions: "",
      HideNavOnTransForm: 0,
      ShowProductDescription: 1,
      MaxAdditionalCharges: 5,
      ComboPriceDistribution: "ratio",
      BelowPurchasePriceAction: "warn",
      DefaultTransactionType: "regular",
      AutoDraftSave: 1,
      AutoUpdatePurchasePrice: "off",
      EnableCostCenter: 0,
    };
    for (const [column, value] of Object.entries(defaults)) {
      if (row[column] === undefined || row[column] === null) row[column] = value;
    }
    return row;
  }

  private async loadAttachmentConfig(): Promise<Record<string, unknown>> {
    const rows = await this.sessionData.getAttachmentSlotConfig().catch(() => []);
    const config: Record<string, unknown> = {};
    for (const row of rows) {
      config[String(row.SlotKey)] = {
        IsEnabled: toInt(row.IsEnabled) !== 0,
        MaxFiles: toInt(row.MaxFiles),
        MaxFileSizeMB: Number(row.MaxFileSizeMB) || 0,
        MaxTotalSizeMB: Number(row.MaxTotalSizeMB) || 0,
        AllowMultiple: toInt(row.AllowMultiple) !== 0,
        AcceptedTypes: row.AcceptedTypes,
      };
    }
    await this.upstash.set(this.upstash.globalKey("global-attach-cfg"), config, 0);
    return config;
  }

  private async loadSignatures(userUID: number, orgUID: number): Promise<Record<string, unknown>[]> {
    const rows = await this.sessionData.getUserSignatures(userUID, orgUID).catch(() => []);
    const cdnBase = (process.env.FILE_UPLOAD === "amazonaws" ? process.env.CDN_URL : process.env.CFLARE_R2_CDN) || "";
    return rows.map((sig) => ({
      SignatureUID: toInt(sig.SignatureUID),
      Label: sig.Label,
      SignatureType: sig.SignatureType,
      ImgSrc: sig.SignatureType === "Draw" ? sig.DrawData ?? "" : cdnBase + (sig.ImagePath ?? ""),
      IsDefault: toInt(sig.IsDefault),
    }));
  }

  // Login_model::_loadOrgSubscription — fails open so login is never blocked by this lookup.
  private async loadOrgSubscription(orgUID: number): Promise<NonNullable<ErpSessionPayload["Subscription"]>> {
    const subscription = { PlanName: "Free Trial", Status: "Trial", EndDate: "", GracePeriodDays: 7, IsExpired: false };
    try {
      const row = await this.sessionData.getLatestOrgSubscription(orgUID);
      if (row) {
        subscription.PlanName = row.PlanName ?? "Free Trial";
        subscription.Status = row.Status ?? "Trial";
        subscription.EndDate = row.EndDate ?? "";
        subscription.GracePeriodDays = row.GracePeriodDays === null ? 7 : toInt(row.GracePeriodDays);
        if (row.SectorPlanUID !== null && row.SectorPlanUID !== undefined) {
          (subscription as Record<string, unknown>).SectorPlanUID = toInt(row.SectorPlanUID);
        }
        const end = parseDateTime(row.EndDate);
        const graceEnd = end ? end.getTime() + subscription.GracePeriodDays * 86400 * 1000 : 0;
        subscription.IsExpired =
          (end !== null && Date.now() > graceEnd) || ["Expired", "Cancelled", "Suspended"].includes(row.Status ?? "");
      }
    } catch (err) {
      this.logger.warn(`Subscription lookup failed for org ${orgUID}: ${(err as Error).message}`);
    }
    return subscription;
  }
}
