import { Injectable, Logger } from "@nestjs/common";
import { RedisService } from "../../common/redis/redis.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { ErpSessionPayload } from "../../auth/interfaces/erp-session.interface";
import { DatabaseService } from "../../core/database/database.service";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { WriteContext } from "../../core/request/write-context";
import { CiValidationError } from "../../core/response/ci-response";
import { postInt, postJsonArray } from "../../core/utils/form-values";
import { OrgInfoCacheService } from "../../libraries/org-info-cache/org-info-cache.service";
import { SessionDataRepository } from "../../auth/repositories/session-data.repository";
import { SessionSyncService } from "../session-sync/session-sync.service";
import { ModuleActionInput, PermissionInput, RolesRepository, TabInput } from "./roles.repository";

type Form = Record<string, unknown>;

// Settings → Roles (CI3 Roles controller): roles and their menu permissions.
@Injectable()
export class RolesService {
  private readonly logger = new Logger(RolesService.name);

  constructor(
    private readonly repo: RolesRepository,
    private readonly db: DatabaseService,
    private readonly orgSettings: OrgSettingsService,
    private readonly redis: RedisService,
    private readonly upstash: UpstashService,
    private readonly orgInfoCache: OrgInfoCacheService,
    private readonly sessionSync: SessionSyncService,
    private readonly sessionData: SessionDataRepository
  ) {}

  // index — roles plus every menu and sub menu for the permission matrix
  async getPageData(orgUID: number) {
    const [roles, menus] = await Promise.all([this.repo.list(orgUID), this.repo.menusForMatrix(orgUID)]);
    return { RolesList: roles, AllMainMenus: menus.main, AllSubMenus: menus.sub };
  }

  // getFirstRoleUID — used by the subscription pages for the admin role
  async getFirstRoleUID(orgUID: number) {
    return { RoleUID: await this.repo.firstRoleUID(orgUID) };
  }

  // getRolePermissions — of a role this organisation can see
  async getPermissions(orgUID: number, roleUID: number) {
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!(await this.repo.find(orgUID, roleUID))) throw new CiValidationError("Role not found.");
    const perms = await this.repo.permissions(roleUID);
    return { Data: perms };
  }

  // getModuleActions — actions for a specific module for a role (lazy-loaded by the modal)
  async getModuleActions(orgUID: number, roleUID: number, moduleUID: number) {
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!moduleUID) throw new CiValidationError("ModuleUID is required.");
    const actions = await this.repo.moduleActionsForModule(roleUID, orgUID, moduleUID);
    return { Data: actions };
  }

  // saveRole — create or rename (not a global or default role), with permissions when they are posted
  async save(form: Form, ctx: WriteContext, branchUID: number | null) {
    const { orgUID, userUID } = ctx;
    let roleUID = postInt(form, "RoleUID");
    const isUpdate = roleUID > 0;
    const name = String(form.RoleName ?? "").trim();
    if (!name) throw new CiValidationError("Role name is required.");
    if (isUpdate) {
      const role = await this.repo.find(orgUID, roleUID);
      if (!role) throw new CiValidationError("Role not found.");
      if (Number(role.IsGlobal)) throw new CiValidationError("Global roles cannot be modified.");
      if (Number(role.IsDefault)) throw new CiValidationError("Default roles cannot be renamed.");
    }

    const { mainMenus, subMenus } = RolesService.postedPermissions(form);
    const data = { Name: name, OrgUID: orgUID, BranchUID: branchUID, IsActive: 1, IsDeleted: 0 };
    await this.db.write.transaction(async (trx) => {
      if (isUpdate) await this.repo.update(orgUID, roleUID, { ...data, UpdatedBy: userUID }, trx);
      else {
        // UpdatedBy has no default in RolesTbl (CI3's insert leaves it out and fails)
        roleUID = await this.repo.insert({ ...data, CreatedBy: userUID, UpdatedBy: userUID }, trx);
        await this.repo.seedRoleModuleActions(trx, roleUID, orgUID);
        await this.repo.seedRoleTabs(trx, roleUID, orgUID);
      }
      if (mainMenus.length > 0 || subMenus.length > 0) await this.repo.savePermissions(trx, roleUID, orgUID, mainMenus, subMenus, userUID);
    });
    await this.clearRoleMenuCaches(orgUID, roleUID);
    return { Message: isUpdate ? "Role updated successfully." : "Role created successfully.", UID: roleUID };
  }

  // saveRolePermissions — then the logged-in user's session and the org-info cache are rebuilt
  async savePermissions(form: Form, ctx: WriteContext, sessionKey: string | undefined) {
    const roleUID = postInt(form, "RoleUID");
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!(await this.repo.find(ctx.orgUID, roleUID))) throw new CiValidationError("Role not found.");

    const { mainMenus, subMenus } = RolesService.postedPermissions(form);
    await this.db.write.transaction((trx) => this.repo.savePermissions(trx, roleUID, ctx.orgUID, mainMenus, subMenus, ctx.userUID));
    await this.clearRoleMenuCaches(ctx.orgUID, roleUID);
    await this.sessionSync.refresh(sessionKey);
    await this.orgInfoCache.refresh(ctx.orgUID);
    await this._markPermsDirty(ctx.orgUID, roleUID);
    return { Message: "Permissions saved successfully." };
  }

  /* Sets the role-perms-dirty-{roleUID} Redis key, stamps DB, and fan-outs PermsDirtyAt to all
   * active sessions for this role so CI3 Middleware detects the change on the user's very next page. */
  private async _markPermsDirty(orgUID: number, roleUID: number): Promise<void> {
    const dirtyTs = Math.floor(Date.now() / 1000);
    const orgToken = (await this.orgSettings.get(orgUID)).OrgToken;
    const dirtyKey         = this.redis.orgKey(`role-perms-dirty-${roleUID}`, orgToken);
    const activeSessionKey = this.redis.orgKey(`role-active-sessions-${roleUID}`, orgToken);

    await Promise.all([
      this.upstash.set(dirtyKey, dirtyTs, 86400),
      this.db.write("UserRole.RolesTbl").where({ RoleUID: roleUID }).update({ PermsDirtyAt: new Date() }),
    ]);

    // Fan-out: push PermsDirtyAt into every active session for this role.
    const sessionKeys = await this.upstash.smembers(activeSessionKey).catch(() => []);
    if (sessionKeys.length === 0) return;

    await Promise.allSettled(
      sessionKeys.map(async (sessionKey) => {
        const [session, remainingTtl] = await Promise.all([
          this.upstash.get<ErpSessionPayload>(sessionKey),
          this.upstash.ttl(sessionKey),
        ]);
        if (!session?.User || remainingTtl <= 0) {
          // Session expired — remove stale key from tracking set.
          await this.upstash.srem(activeSessionKey, sessionKey).catch(() => undefined);
          return;
        }
        session.User.PermsDirtyAt = dirtyTs;
        await this.upstash.set(sessionKey, session, remainingTtl);
      })
    ).catch((err) => this.logger.error(`_markPermsDirty fan-out failed for role ${roleUID}: ${(err as Error).message}`));
  }

  // getRoleTabs — plan-active tabs for a module with this role's CanView status (Tabs modal lazy-load)
  async getRoleTabs(orgUID: number, roleUID: number, moduleUID: number) {
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!moduleUID) throw new CiValidationError("ModuleUID is required.");
    const tabs = await this.repo.tabsForModule(roleUID, orgUID, moduleUID);
    return { Data: tabs };
  }

  // saveRoleTabs — saves tab CanView toggles for a role, then rebuilds its tabs cache immediately
  async saveRoleTabs(form: Form, ctx: WriteContext) {
    const roleUID = postInt(form, "RoleUID");
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!(await this.repo.find(ctx.orgUID, roleUID))) throw new CiValidationError("Role not found.");
    const tabs = postJsonArray<TabInput>(form, "Tabs");
    await this.db.write.transaction((trx) => this.repo.saveTabs(trx, roleUID, ctx.orgUID, tabs, ctx.userUID));
    const orgToken = (await this.orgSettings.get(ctx.orgUID)).OrgToken;
    const redisKey = this.redis.orgKey(`role-tabs-${roleUID}`, orgToken);
    const [freshMap, remainingTtl] = await Promise.all([
      this.sessionData.getRoleTabsMap(roleUID, ctx.orgUID),
      this.upstash.ttl(redisKey),
    ]);
    await this.upstash.set(redisKey, freshMap, remainingTtl > 0 ? remainingTtl : 86400);
    return { Message: "Tab permissions saved." };
  }

  // saveRoleModuleActions — saves action toggles for a role, then rebuilds its actions cache immediately
  async saveModuleActions(form: Form, ctx: WriteContext) {
    const roleUID = postInt(form, "RoleUID");
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    if (!(await this.repo.find(ctx.orgUID, roleUID))) throw new CiValidationError("Role not found.");
    const actions = postJsonArray<ModuleActionInput>(form, "ModuleActions");
    await this.db.write.transaction((trx) => this.repo.saveModuleActions(trx, roleUID, ctx.orgUID, actions, ctx.userUID));
    const orgToken = (await this.orgSettings.get(ctx.orgUID)).OrgToken;
    const redisKey = this.redis.orgKey(`role-module-actions-${roleUID}`, orgToken);
    const [freshMap, remainingTtl] = await Promise.all([
      this.sessionData.getRoleModuleActionsMap(roleUID, ctx.orgUID),
      this.upstash.ttl(redisKey),
    ]);
    await this.upstash.set(redisKey, freshMap, remainingTtl > 0 ? remainingTtl : 86400);
    return { Message: "Actions saved successfully." };
  }

  // deleteRole — not a global, default or assigned role
  async delete(roleUID: number, ctx: WriteContext) {
    if (!roleUID) throw new CiValidationError("RoleUID is required.");
    const role = await this.repo.find(ctx.orgUID, roleUID);
    if (!role) throw new CiValidationError("Role not found.");
    if (Number(role.IsGlobal)) throw new CiValidationError("Global roles cannot be deleted.");
    if (Number(role.IsDefault)) throw new CiValidationError("Default roles cannot be deleted.");
    if (await this.repo.inUse(roleUID)) throw new CiValidationError("This role is assigned to one or more users. Reassign them first.");
    await this.db.write.transaction(async (trx) => {
      await this.repo.update(ctx.orgUID, roleUID, { IsDeleted: 1, IsActive: 0, UpdatedBy: ctx.userUID }, trx);
      await trx("UserRole.RoleModuleActionsTbl").where({ RoleUID: roleUID }).delete();
    });
    return { Message: "Role deleted successfully." };
  }

  // The role's menu and action caches, so its users get the new permissions on their next login / refresh
  private async clearRoleMenuCaches(orgUID: number, roleUID: number): Promise<void> {
    const orgToken = (await this.orgSettings.get(orgUID)).OrgToken;
    await this.upstash.del(
      this.redis.orgKey(`role-menus-${roleUID}`, orgToken),
      this.redis.orgKey(`role-submenus-${roleUID}`, orgToken),
      this.redis.orgKey(`role-module-actions-${roleUID}`, orgToken),
      this.redis.orgKey(`role-tabs-${roleUID}`, orgToken)
    );
  }

  // MainMenus / SubMenus — posted as arrays or as JSON strings
  private static postedPermissions(form: Form) {
    return { mainMenus: postJsonArray<PermissionInput>(form, "MainMenus"), subMenus: postJsonArray<PermissionInput>(form, "SubMenus") };
  }
}
