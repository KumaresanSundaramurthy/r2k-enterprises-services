import { Injectable } from "@nestjs/common";
import { CacheHelperService } from "../../libraries/cache-helper/cache-helper.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { WriteContext } from "../../core/request/write-context";
import { CiValidationError } from "../../core/response/ci-response";
import { postInt, postValue } from "../../core/utils/form-values";
import { CostCenterRepository } from "./cost-center.repository";

type Form = Record<string, unknown>;
const text = (f: Form, k: string) => String(postValue(f, k) ?? "").trim();

@Injectable()
export class CostCenterService {
  constructor(
    private readonly repo: CostCenterRepository,
    private readonly orgSettings: OrgSettingsService,
    private readonly cacheHelper: CacheHelperService,
    private readonly upstash: UpstashService,
  ) {}

  async getPage(orgUID: number, pageNo: number, rowLimit: number | undefined, search: string) {
    const limit = await this.orgSettings.resolveRowLimit(orgUID, rowLimit);
    const page  = Math.max(1, pageNo);
    const { rows, total } = await this.repo.page(orgUID, search, limit, (page - 1) * limit);
    return { Data: rows, TotalCount: total, PageNo: page, RowLimit: limit };
  }

  getList(orgUID: number) {
    return this.repo.list(orgUID);
  }

  getReport(orgUID: number, dateFrom: string, dateTo: string) {
    return this.repo.report(orgUID, dateFrom, dateTo);
  }

  async save(ctx: WriteContext, form: Form) {
    const uid  = postInt(form, "CostCenterUID");
    const name = text(form, "Name");
    if (!name) throw new CiValidationError("Cost center name is required.");
    if (name.length > 100) throw new CiValidationError("Name must be 100 characters or fewer.");

    const desc      = text(form, "Description") || null;
    const now       = new Date().toISOString().slice(0, 19).replace("T", " ");
    if (uid === 0) {
      const isFirst = !(await this.repo.hasAny(ctx.orgUID));
      await this.repo.insert({ OrgUID: ctx.orgUID, Name: name, Description: desc, IsActive: 1, IsDefault: isFirst ? 1 : 0, IsDeleted: 0, CreatedBy: ctx.userUID, UpdatedBy: ctx.userUID, CreatedOn: now, UpdatedOn: now });
    } else {
      if (!(await this.repo.find(ctx.orgUID, uid))) throw new CiValidationError("Cost center not found.");
      await this.repo.update(ctx.orgUID, uid, { Name: name, Description: desc, UpdatedBy: ctx.userUID, UpdatedOn: now });
    }
    void this._bustCache(ctx.orgUID);
    return { Message: uid ? "Updated." : "Created.", ...(await this._refreshed(ctx.orgUID, form)) };
  }

  async toggle(ctx: WriteContext, form: Form) {
    const uid    = postInt(form, "CostCenterUID");
    const active = postInt(form, "IsActive");
    if (!uid) throw new CiValidationError("Invalid.");
    if (!(await this.repo.find(ctx.orgUID, uid))) throw new CiValidationError("Cost center not found.");
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await this.repo.update(ctx.orgUID, uid, { IsActive: active ? 1 : 0, UpdatedBy: ctx.userUID, UpdatedOn: now });
    void this._bustCache(ctx.orgUID);
    return { Message: active ? "Activated." : "Deactivated.", ...(await this._refreshed(ctx.orgUID, form)) };
  }

  async setDefault(ctx: WriteContext, form: Form) {
    const uid = postInt(form, "CostCenterUID");
    if (!uid) throw new CiValidationError("Invalid.");
    if (!(await this.repo.find(ctx.orgUID, uid))) throw new CiValidationError("Cost center not found.");
    await this.repo.setDefault(ctx.orgUID, uid, ctx.userUID);
    void this._bustCache(ctx.orgUID);
    return { Message: "Default updated.", ...(await this._refreshed(ctx.orgUID, form)) };
  }

  async delete(ctx: WriteContext, form: Form) {
    const uid = postInt(form, "CostCenterUID");
    if (!uid) throw new CiValidationError("Invalid.");
    if (!(await this.repo.find(ctx.orgUID, uid))) throw new CiValidationError("Cost center not found.");
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await this.repo.update(ctx.orgUID, uid, { IsDeleted: 1, UpdatedBy: ctx.userUID, UpdatedOn: now });
    void this._bustCache(ctx.orgUID);
    return { Message: "Deleted.", ...(await this._refreshed(ctx.orgUID, form)) };
  }

  private async _bustCache(orgUID: number): Promise<void> {
    try {
      const { OrgToken } = await this.orgSettings.get(orgUID);
      await this.cacheHelper.deleteKeys(this.upstash.orgKey("cost-centers", OrgToken));
    } catch { /* fire-and-forget — cache bust failure must not break the response */ }
  }

  private async _refreshed(orgUID: number, form: Form) {
    const search = text(form, "SearchAllData");
    return this.getPage(orgUID, postInt(form, "CurrentPage") || 1, postInt(form, "RowLimit") || undefined, search);
  }
}
