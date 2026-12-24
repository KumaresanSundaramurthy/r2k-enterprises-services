import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../../core/database/database.service";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { WriteContext } from "../../core/request/write-context";
import { CiValidationError } from "../../core/response/ci-response";
import { postInt, postIntList, postString, postValue } from "../../core/utils/form-values";
import { AuditLogService } from "../../libraries/audit-log/audit-log.service";
import { CacheHelperService } from "../../libraries/cache-helper/cache-helper.service";
import { CustomerCacheService } from "./customer-cache.service";
import { CustomerGroupsRepository } from "./customer-groups.repository";
import { CustomerGroupsService } from "./customer-groups.service";
import { GroupFormDto, GroupIdDto, GroupStatusDto } from "./dto/customer-group.dto";

/** Customer group create / update / delete / status (CI3 Customers controller group write actions). */
@Injectable()
export class CustomerGroupWriteService {
  constructor(
    private readonly db: DatabaseService,
    private readonly groups: CustomerGroupsRepository,
    private readonly groupsRead: CustomerGroupsService,
    private readonly orgSettings: OrgSettingsService,
    private readonly cacheHelper: CacheHelperService,
    private readonly customerCache: CustomerCacheService,
    private readonly audit: AuditLogService
  ) {}

  // addGroupData — the group and its members in one transaction; Tamil text, caches and audit afterwards.
  async create(form: GroupFormDto, ctx: WriteContext) {
    const row = await this.buildRow(form, ctx);
    const memberUIDs = postIntList(form, "MemberUIDs");
    const primaryUID = postInt(form, "PrimaryUID");

    const groupUID = await this.db.transaction(async (trx) => {
      const uid = await this.groups.insertGroup(trx, { ...row, OrgUID: ctx.orgUID, IsActive: 1, CreatedBy: ctx.userUID });
      if (memberUIDs.length > 0) await this.groups.assignMembers(trx, ctx.orgUID, uid, memberUIDs, primaryUID, ctx.userUID);
      return uid;
    });

    await this.afterSave(ctx, groupUID, memberUIDs);
    await this.audit.log(ctx, {
      action: "CREATE_CUSTOMER_GROUP",
      entityType: "CustomerGroup",
      entityUID: groupUID,
      entityRef: String(row.GroupName),
      summary: `Created customer group ${row.GroupName}`,
      module: "Customers",
      category: "MASTER",
      newValues: row,
    });
    return { Message: "Customer Group created successfully.", GroupUID: groupUID, GroupName: row.GroupName };
  }

  // updateGroupData — group fields and the member list (members not listed are removed).
  async update(form: GroupFormDto, ctx: WriteContext) {
    const groupUID = postInt(form, "GroupUID");
    if (!groupUID) throw new CiValidationError("Group ID is missing.");
    const row = await this.buildRow(form, ctx);
    const before = await this.groups.findByUID(ctx.orgUID, groupUID);
    if (!before) throw new CiValidationError("Group not found.");
    const previousMembers = await this.groups.findMemberUIDs(ctx.orgUID, groupUID);
    const memberUIDs = postIntList(form, "MemberUIDs");

    await this.db.transaction(async (trx) => {
      await this.groups.updateGroup(ctx.orgUID, groupUID, row, trx);
      await this.groups.syncMembers(trx, ctx.orgUID, groupUID, memberUIDs, postInt(form, "PrimaryUID"), ctx.userUID);
    });

    // Removed members' cache entries change too (their GroupUID is cleared)
    await this.afterSave(ctx, groupUID, [...new Set([...previousMembers, ...memberUIDs])]);
    await this.audit.log(ctx, {
      action: "UPDATE_CUSTOMER_GROUP",
      entityType: "CustomerGroup",
      entityUID: groupUID,
      entityRef: String(row.GroupName),
      summary: `Updated customer group ${row.GroupName}`,
      module: "Customers",
      category: "MASTER",
      oldValues: before,
      newValues: row,
    });
    return { Message: "Customer Group updated successfully.", GroupUID: groupUID, GroupName: row.GroupName };
  }

  // deleteGroup — unlinks every member, soft-deletes the group, returns the refreshed groups page.
  async delete(dto: GroupIdDto, ctx: WriteContext) {
    const groupUID = postInt(dto, "GroupUID");
    if (!groupUID) throw new CiValidationError("Group ID is missing.");
    const before = await this.groups.findByUID(ctx.orgUID, groupUID);
    if (!before) throw new CiValidationError("Group not found.");
    const members = await this.groups.findMemberUIDs(ctx.orgUID, groupUID);

    await this.db.transaction(async (trx) => {
      await this.groups.syncMembers(trx, ctx.orgUID, groupUID, [], 0, ctx.userUID);
      await this.groups.updateGroup(ctx.orgUID, groupUID, { IsDeleted: 1, IsActive: 0, UpdatedBy: ctx.userUID }, trx);
    });

    const org = await this.orgSettings.get(ctx.orgUID);
    await this.cacheHelper.removeCustomerGroupEntry(org.OrgToken, groupUID);
    for (const customerUID of members) await this.customerCache.refresh(ctx.orgUID, org.OrgToken, customerUID);
    await this.audit.log(ctx, {
      action: "DELETE_CUSTOMER_GROUP",
      entityType: "CustomerGroup",
      entityUID: groupUID,
      entityRef: before.GroupName ?? "",
      summary: `Deleted customer group #${groupUID}`,
      module: "Customers",
      category: "MASTER",
      oldValues: before,
    });
    return { Message: "Group deleted successfully.", ...(await this.pageAfterChange(dto, ctx.orgUID)) };
  }

  // toggleGroupStatus — an inactive group is removed from the dropdown cache.
  async setStatus(dto: GroupStatusDto, ctx: WriteContext) {
    const groupUID = postInt(dto, "GroupUID");
    const isActive = postInt(dto, "IsActive");
    if (!groupUID) throw new CiValidationError("Group ID is missing.");
    if (isActive !== 0 && isActive !== 1) throw new CiValidationError("Invalid status value.");

    const updated = await this.groups.updateGroup(ctx.orgUID, groupUID, { IsActive: isActive, UpdatedBy: ctx.userUID });
    if (updated === 0) throw new CiValidationError("Group not found.");

    const org = await this.orgSettings.get(ctx.orgUID);
    if (isActive === 1) await this.refreshGroupCache(ctx.orgUID, org.OrgToken, groupUID);
    else await this.cacheHelper.removeCustomerGroupEntry(org.OrgToken, groupUID);

    await this.audit.log(ctx, {
      action: "TOGGLE_CUSTOMER_GROUP_STATUS",
      entityType: "CustomerGroup",
      entityUID: groupUID,
      details: { isActive },
      summary: `${isActive ? "Activated" : "Deactivated"} customer group #${groupUID}`,
      module: "Customers",
      category: "MASTER",
      oldValues: { IsActive: 1 - isActive },
      newValues: { IsActive: isActive },
    });
    return { Message: "Status updated successfully.", ...(await this.pageAfterChange(dto, ctx.orgUID)) };
  }

  // CustomerGroupTbl row from the form.
  private async buildRow(form: GroupFormDto, ctx: WriteContext): Promise<Record<string, unknown>> {
    const trimmed = (key: string) => String(postValue(form, key, "") ?? "").trim();
    if (!trimmed("GroupName")) throw new CiValidationError("Group Name is required.");

    const validTypes = await this.groups.findGroupTypes("customers");
    const groupType = postString(form, "GroupType") ?? "";
    return {
      GroupCode: trimmed("GroupCode") || null,
      GroupName: trimmed("GroupName"),
      GroupType: validTypes.includes(groupType) ? groupType : "Business Group",
      ContactPerson: trimmed("ContactPerson") || null,
      Mobile: trimmed("Mobile") || null,
      MobileCountryCode: trimmed("MobileCountryCode") || null,
      Email: trimmed("Email") || null,
      GSTNo: trimmed("GSTIN").toUpperCase() || null,
      GSTINValidated: postInt(form, "GSTINValidated"),
      AddrLine1: trimmed("AddrLine1") || null,
      AddrLine2: trimmed("AddrLine2") || null,
      AddrCity: trimmed("AddrCity") || null,
      AddrState: trimmed("AddrState") || null,
      AddrStateCode: trimmed("AddrStateCode") || null,
      AddrPincode: trimmed("AddrPincode") || null,
      Notes: trimmed("Notes") || null,
      UpdatedBy: ctx.userUID,
    };
  }

  // After commit: group dropdown cache and the members' customer cache entries.
  private async afterSave(ctx: WriteContext, groupUID: number, memberUIDs: number[]) {
    const org = await this.orgSettings.get(ctx.orgUID);
    await this.refreshGroupCache(ctx.orgUID, org.OrgToken, groupUID);
    for (const customerUID of memberUIDs) await this.customerCache.refresh(ctx.orgUID, org.OrgToken, customerUID);
  }

  // upsertCustomerGroup — only active groups are cached
  private async refreshGroupCache(orgUID: number, orgToken: string, groupUID: number) {
    const group = await this.groups.findActiveDropdownRow(orgUID, groupUID);
    if (group) await this.cacheHelper.writeCustomerGroupEntry(orgToken, group);
  }

  // The groups page shown after delete / status change (CI3 returned it rendered; here as data)
  private async pageAfterChange(dto: GroupIdDto, orgUID: number) {
    const pageNo = postInt(dto, "PageNo") || 1;
    const { Data, TotalCount, PageNo, RowLimit, Stats } = await this.groupsRead.getPage(orgUID, pageNo, {});
    return { Data, TotalCount, PageNo, RowLimit, Stats };
  }
}
