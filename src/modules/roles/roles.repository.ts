import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

export type Row = Record<string, unknown>;

// One permission row posted from the matrix (MainMenuUID or SubMenuUID with its flags)
export interface PermissionInput {
  MainMenuUID?: number | string;
  SubMenuUID?: number | string;
  CanView?: number | string;
  Sorting?: number | string;
}

// One module-action row posted from the Actions modal
export interface ModuleActionInput {
  OrgModuleActionUID?: number | string;
  IsEnabled?: number | string;
}

// One tab row posted from the Tabs modal
export interface TabInput {
  ModuleUID?: number | string;
  CanView?: number | string;
}

const ROLES = "UserRole.RolesTbl";
const flag = (value: unknown) => (Number(value ?? 0) ? 1 : 0);

// CI3 Roles_model.
@Injectable()
export class RolesRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  // getRolesList — the organisation's roles and the global ones (first), with how many users have each
  async list(orgUID: number): Promise<Row[]> {
    return this.read(`${ROLES} as R`)
      .select(
        "R.RoleUID", "R.Name", "R.IsDefault", "R.IsGlobal", "R.IsActive", "R.CreatedOn",
        this.read.raw("(SELECT COUNT(*) FROM Users.UserTbl U WHERE U.RoleUID = R.RoleUID AND U.OrgUID = ? AND U.IsDeleted = 0) AS UserCount", [orgUID])
      )
      .where((qb) => qb.where("R.OrgUID", orgUID).orWhere("R.IsGlobal", 1))
      .where("R.IsDeleted", 0)
      .orderBy([
        { column: "R.IsGlobal", order: "desc" },
        { column: "R.RoleUID", order: "asc" },
      ]);
  }

  // Roles_model::getFirstRoleUID — the organisation's oldest role (its admin role); 0 when it has none
  async firstRoleUID(orgUID: number): Promise<number> {
    const row = await this.read(ROLES).select("RoleUID").where({ OrgUID: orgUID, IsDeleted: 0 }).orderBy("RoleUID", "asc").first();
    return row ? Number(row.RoleUID) : 0;
  }

  // A role the organisation can see (its own or a global one)
  async find(orgUID: number, roleUID: number): Promise<Row | null> {
    const row = await this.read(ROLES)
      .select("RoleUID", "Name", "OrgUID", "IsDefault", "IsGlobal")
      .where({ RoleUID: roleUID, IsDeleted: 0 })
      .where((qb) => qb.where("OrgUID", orgUID).orWhere("IsGlobal", 1))
      .first();
    return row ?? null;
  }

  // getAllMenusForMatrix — the organisation's main menus and sub menus, with HasTabs flag per sub menu
  async menusForMatrix(orgUID: number): Promise<{ main: Row[]; sub: Row[] }> {
    const [main, sub, tabParentRows] = await Promise.all([
      this.read("Modules.MainMenusTbl as MM")
        .select(
          "MM.MainMenuUID", "MM.Name", "MM.Icon", "MM.Sorting",
          this.read.raw("COALESCE(MM.IsDirectLink, 0) AS IsDirectLink"),
          this.read.raw("COALESCE(M.ModuleUID, 0) AS ModuleUID"),
          this.read.raw("COALESCE(M.DisplayName, MM.Name) AS ModuleName")
        )
        .leftJoin("Modules.ModuleTbl as M", function () {
          this.on("M.ControllerName", "=", "MM.DirectUrl").andOnNull("M.ParentModuleUID");
        })
        .where({ "MM.OrgUID": orgUID, "MM.IsDeleted": 0, "MM.IsActive": 1 })
        .orderBy("MM.Sorting", "asc"),
      this.read("Modules.SubMenusTbl as SM")
        .select(
          "SM.SubMenuUID", "SM.MainMenuUID", "SM.ParentSubMenuUID", "SM.IsParent",
          "SM.Name", "SM.UrlPath as ControllerName", "SM.Icon", "SM.Sorting",
          this.read.raw("COALESCE(M.ModuleUID, 0) AS ModuleUID"),
          this.read.raw("COALESCE(M.DisplayName, SM.Name) AS ModuleName")
        )
        .leftJoin("Modules.ModuleTbl as M", function () {
          this.on("M.ControllerName", "=", "SM.UrlPath").andOnNull("M.ParentModuleUID");
        })
        .where({ "SM.OrgUID": orgUID, "SM.IsDeleted": 0, "SM.IsActive": 1 })
        .orderBy([
          { column: "SM.MainMenuUID", order: "asc" },
          { column: "SM.Sorting", order: "asc" },
        ]),
      // Which parent ModuleUIDs have plan-active tabs for this org?
      this.read("Modules.SectorTabsTbl as ST")
        .select("M.ParentModuleUID")
        .join("Modules.ModuleTbl as M", "M.ModuleUID", "ST.ModuleUID")
        .where({ "ST.OrgUID": orgUID, "ST.IsActive": 1, "ST.IsDeleted": 0 })
        .whereNotNull("M.ParentModuleUID")
        .distinct(),
    ]);
    const tabParentSet = new Set((tabParentRows as Row[]).map((r) => Number(r.ParentModuleUID)));
    const markedMain = (main as Row[]).map((m) => ({ ...m, HasTabs: tabParentSet.has(Number(m.ModuleUID)) ? 1 : 0 }));
    const markedSub  = (sub as Row[]).map((s) => ({ ...s, HasTabs: tabParentSet.has(Number(s.ModuleUID)) ? 1 : 0 }));
    return { main: markedMain, sub: markedSub };
  }

  // getRolePermissions
  async permissions(roleUID: number): Promise<{ main: Row[]; sub: Row[] }> {
    const [main, sub] = await Promise.all([
      this.read("UserRole.RoleMainMenusTbl")
        .select("RoleMainMenuUID", "MainMenuUID", "CanView")
        .where({ RoleUID: roleUID, IsDeleted: 0 }),
      this.read("UserRole.RoleSubMenusTbl")
        .select("RoleSubMenuUID", "SubMenuUID", "CanView")
        .where({ RoleUID: roleUID, IsDeleted: 0 }),
    ]);
    return { main, sub };
  }

  // getModuleActions — all actions for a specific module, with this role's IsEnabled status
  async moduleActionsForModule(roleUID: number, orgUID: number, moduleUID: number): Promise<Row[]> {
    return this.read("Modules.SectorModuleActionsTbl as OMA")
      .select(
        "OMA.OrgModuleActionUID",
        "OMA.ActionCode",
        "OMA.ActionLabel",
        this.read.raw("COALESCE(RMA.IsEnabled, 0) AS IsEnabled")
      )
      .leftJoin("UserRole.RoleModuleActionsTbl as RMA", (qb) => {
        qb.on("RMA.OrgModuleActionUID", "=", "OMA.OrgModuleActionUID")
          .andOnVal("RMA.RoleUID", "=", roleUID as never);
      })
      .where({ "OMA.OrgUID": orgUID, "OMA.ModuleUID": moduleUID })
      .orderBy([{ column: "OMA.Sorting", order: "asc" }, { column: "OMA.ActionCode", order: "asc" }]);
  }

  // tabsForModule — plan-active tabs for a module with this role's CanView status (Tabs modal lazy-load)
  async tabsForModule(roleUID: number, orgUID: number, moduleUID: number): Promise<Row[]> {
    return this.read("Modules.SectorTabsTbl as ST")
      .select(
        "M.ModuleUID",
        "M.TabKey",
        this.read.raw("COALESCE(M.DisplayName, M.Name) AS TabName"),
        this.read.raw("COALESCE(RT.CanView, 1) AS CanView")
      )
      .join("Modules.ModuleTbl as M", "M.ModuleUID", "ST.ModuleUID")
      .leftJoin("UserRole.RoleTabsTbl as RT", (qb) => {
        qb.on("RT.ModuleUID", "=", "ST.ModuleUID")
          .andOnVal("RT.RoleUID", "=", roleUID as never);
      })
      .where({ "ST.OrgUID": orgUID, "ST.IsActive": 1, "ST.IsDeleted": 0, "M.ParentModuleUID": moduleUID })
      .whereNotNull("M.TabKey")
      .orderBy([{ column: "M.Sorting", order: "asc" }, { column: "M.ModuleUID", order: "asc" }]);
  }

  // seedRoleModuleActions — pre-populate RoleModuleActionsTbl for a newly created role (all disabled)
  async seedRoleModuleActions(trx: Knex.Transaction, roleUID: number, orgUID: number): Promise<void> {
    const orgActions = (await trx("Modules.SectorModuleActionsTbl")
      .where({ OrgUID: orgUID })
      .select("OrgModuleActionUID")) as Row[];
    if (!orgActions.length) return;
    await trx("UserRole.RoleModuleActionsTbl")
      .insert(orgActions.map((r) => ({ RoleUID: roleUID, OrgUID: orgUID, OrgModuleActionUID: Number(r.OrgModuleActionUID), IsEnabled: 0 })))
      .onConflict(["RoleUID", "OrgModuleActionUID"])
      .ignore();
  }

  // seedRoleTabs — pre-populate RoleTabsTbl for a newly created role (CanView=1 for plan-active tabs)
  async seedRoleTabs(trx: Knex.Transaction, roleUID: number, orgUID: number): Promise<void> {
    const tabs = (await trx("Modules.SectorTabsTbl")
      .where({ OrgUID: orgUID, IsActive: 1, IsDeleted: 0 })
      .select("ModuleUID")) as Row[];
    if (!tabs.length) return;
    await trx("UserRole.RoleTabsTbl")
      .insert(tabs.map((r) => ({ RoleUID: roleUID, OrgUID: orgUID, ModuleUID: Number(r.ModuleUID), CanView: 1 })))
      .onConflict(["RoleUID", "ModuleUID"])
      .ignore();
  }

  // saveRoleTabs — bulk upsert into RoleTabsTbl
  async saveTabs(trx: Knex.Transaction, roleUID: number, orgUID: number, tabs: TabInput[], userUID: number): Promise<void> {
    if (!tabs.length) return;
    const now = trx.fn.now();
    const rows = tabs
      .filter((t) => Number(t.ModuleUID) > 0)
      .map((t) => ({
        RoleUID: roleUID,
        OrgUID: orgUID,
        ModuleUID: Number(t.ModuleUID),
        CanView: Number(t.CanView ?? 0) ? 1 : 0,
        UpdatedBy: userUID,
        UpdatedOn: now,
        CreatedBy: userUID,
        CreatedOn: now,
      }));
    if (!rows.length) return;
    await trx("UserRole.RoleTabsTbl")
      .insert(rows)
      .onConflict(["RoleUID", "ModuleUID"])
      .merge({
        CanView: trx.raw("VALUES(CanView)"),
        UpdatedBy: trx.raw("VALUES(UpdatedBy)"),
        UpdatedOn: trx.raw("VALUES(UpdatedOn)"),
      });
  }

  // saveRoleModuleActions — bulk upsert into RoleModuleActionsTbl
  async saveModuleActions(trx: Knex.Transaction, roleUID: number, orgUID: number, actions: ModuleActionInput[], userUID: number): Promise<void> {
    if (!actions.length) return;
    const now = trx.fn.now();
    const rows = actions
      .filter((a) => Number(a.OrgModuleActionUID) > 0)
      .map((a) => ({
        RoleUID: roleUID,
        OrgUID: orgUID,
        OrgModuleActionUID: Number(a.OrgModuleActionUID),
        IsEnabled: Number(a.IsEnabled ?? 0) ? 1 : 0,
        UpdatedBy: userUID,
        UpdatedOn: now,
        CreatedBy: userUID,
        CreatedOn: now,
      }));
    if (!rows.length) return;
    await trx("UserRole.RoleModuleActionsTbl")
      .insert(rows)
      .onConflict(["RoleUID", "OrgModuleActionUID"])
      .merge({
        IsEnabled: trx.raw("VALUES(IsEnabled)"),
        UpdatedBy: trx.raw("VALUES(UpdatedBy)"),
        UpdatedOn: trx.raw("VALUES(UpdatedOn)"),
      });
  }

  /* TEMP: queried per page load until role-module-actions are stored in Redis at login.
   * Delete this method (and pageActionsMap calls) when Redis migration is done. */
  async pageActionsMap(roleUID: number, orgUID: number, controllerName: string): Promise<Record<string, number>> {
    const rows = await this.read("Modules.SectorModuleActionsTbl as OMA")
      .select("OMA.ActionCode", this.read.raw("COALESCE(RMA.IsEnabled, 0) AS IsEnabled"))
      .join("Modules.ModuleTbl as M", "M.ModuleUID", "OMA.ModuleUID")
      .leftJoin("UserRole.RoleModuleActionsTbl as RMA", (qb) => {
        qb.on("RMA.OrgModuleActionUID", "=", "OMA.OrgModuleActionUID")
          .andOnVal("RMA.RoleUID", "=", roleUID as never);
      })
      .where({ "OMA.OrgUID": orgUID, "M.ControllerName": controllerName });
    return Object.fromEntries(rows.map((r) => [String(r.ActionCode), Number(r.IsEnabled)]));
  }

  // isRoleInUse
  async inUse(roleUID: number): Promise<boolean> {
    return !!(await this.read("Users.UserTbl").select("UserUID").where({ RoleUID: roleUID, IsDeleted: 0 }).first());
  }

  async insert(data: Row, trx: Knex.Transaction): Promise<number> {
    const [id] = await trx(ROLES).insert(data);
    return Number(id);
  }

  async update(orgUID: number, roleUID: number, data: Row, trx?: Knex.Transaction): Promise<void> {
    await this.writer(trx)(ROLES).where({ RoleUID: roleUID, OrgUID: orgUID }).update(data);
  }

  // saveRolePermissions — bulk upserts; sub menus are linked to the role's row for their main menu
  async savePermissions(trx: Knex.Transaction, roleUID: number, orgUID: number, mainMenus: PermissionInput[], subMenus: PermissionInput[], userUID: number): Promise<void> {
    const now = trx.fn.now();
    const audit = { IsActive: 1, IsDeleted: 0, UpdatedBy: userUID, UpdatedOn: now, CreatedBy: userUID, CreatedOn: now };

    const mainRows = mainMenus
      .filter((menu) => Number(menu.MainMenuUID) > 0)
      .map((menu) => ({ RoleUID: roleUID, OrgUID: orgUID, MainMenuUID: Number(menu.MainMenuUID), ...RolesRepository.flags(menu), ...audit }));
    if (mainRows.length > 0) {
      await trx("UserRole.RoleMainMenusTbl")
        .insert(mainRows)
        .onConflict()
        .merge({
          CanView: trx.raw("VALUES(CanView)"),
          Sorting: trx.raw("VALUES(Sorting)"),
          IsActive: 1,
          IsDeleted: 0,
          UpdatedBy: trx.raw("VALUES(UpdatedBy)"),
          UpdatedOn: trx.raw("VALUES(UpdatedOn)"),
        });
    }

    const subUIDs = subMenus.map((menu) => Number(menu.SubMenuUID)).filter((uid) => uid > 0);
    if (subUIDs.length === 0) return;
    const links: Row[] = await trx("UserRole.RoleMainMenusTbl as RMM")
      .select("SM.SubMenuUID", "RMM.RoleMainMenuUID")
      .join("Modules.SubMenusTbl as SM", "SM.MainMenuUID", "RMM.MainMenuUID")
      .where("RMM.RoleUID", roleUID)
      .whereIn("SM.SubMenuUID", subUIDs);
    const roleMainMenu = new Map(links.map((link) => [Number(link.SubMenuUID), Number(link.RoleMainMenuUID)]));

    const subRows = subMenus
      .filter((menu) => Number(menu.SubMenuUID) > 0)
      .map((menu) => ({
        RoleUID: roleUID,
        OrgUID: orgUID,
        RoleMainMenuUID: roleMainMenu.get(Number(menu.SubMenuUID)) ?? 0,
        SubMenuUID: Number(menu.SubMenuUID),
        ...RolesRepository.flags(menu),
        ...audit,
      }));
    await trx("UserRole.RoleSubMenusTbl")
      .insert(subRows)
      .onConflict()
      .merge({
        RoleMainMenuUID: trx.raw("VALUES(RoleMainMenuUID)"),
        CanView: trx.raw("VALUES(CanView)"),
        Sorting: trx.raw("VALUES(Sorting)"),
        IsActive: 1,
        IsDeleted: 0,
        UpdatedBy: trx.raw("VALUES(UpdatedBy)"),
        UpdatedOn: trx.raw("VALUES(UpdatedOn)"),
      });
  }

  private static flags(menu: PermissionInput) {
    return {
      CanView: flag(menu.CanView),
      Sorting: Number(menu.Sorting ?? 0) || 0,
    };
  }
}
