import { Injectable } from "@nestjs/common";
import { UpstashService } from "../../common/redis/upstash.service";
import { resolveCdnUrl } from "../../common/utils/php-compat";
import { DatabaseService } from "../../core/database/database.service";

/**
 * The org-info Redis cache CI3 reads for printed documents (Organisation_model::getOrgInfoCached): the
 * organisation's receipt header with its billing address and the logo as a CDN URL.
 */
@Injectable()
export class OrgInfoCacheService {
  private static readonly MEM_TTL_MS = 30_000;
  private readonly memCache = new Map<number, { expires: number; value: Record<string, unknown> | null }>();

  constructor(
    private readonly db: DatabaseService,
    private readonly upstash: UpstashService
  ) {}

  // Deletes and rebuilds org-info (and drops the dispatch-address cache, which CI3 clears with it)
  async refresh(orgUID: number): Promise<void> {
    this.memCache.delete(orgUID);
    const info = await this.receiptInfo(orgUID);
    const orgToken = String(info?.OrgToken ?? "");
    const key = orgToken ? this.upstash.orgKey("org-info", orgToken) : `org-info-${orgUID}`;
    await this.upstash.del(key, this.upstash.orgKey("org-dispatch-addresses-shipping", orgToken));
    if (info) {
      await this.upstash.set(key, { ...info, Logo: resolveCdnUrl(String(info.Logo ?? "")) }, Number(process.env.LOGIN_EXPIRE_SECS) || 86400);
    }
  }

  // getOrgInfoCached — the cached header (built on a miss), for page previews
  async get(orgUID: number): Promise<Record<string, unknown> | null> {
    const mem = this.memCache.get(orgUID);
    if (mem && mem.expires > Date.now()) return mem.value;
    const info = await this.receiptInfo(orgUID);
    if (!info) {
      this.memCache.set(orgUID, { expires: Date.now() + OrgInfoCacheService.MEM_TTL_MS, value: null });
      return null;
    }
    const key = info.OrgToken ? this.upstash.orgKey("org-info", String(info.OrgToken)) : `org-info-${orgUID}`;
    let cached = await this.upstash.get<Record<string, unknown>>(key);
    if (!cached) {
      cached = { ...info, Logo: resolveCdnUrl(String(info.Logo ?? "")) };
      await this.upstash.set(key, cached, Number(process.env.LOGIN_EXPIRE_SECS) || 86400);
    }
    this.memCache.set(orgUID, { expires: Date.now() + OrgInfoCacheService.MEM_TTL_MS, value: cached });
    return cached;
  }

  // Organisation_model::getOrgForReceipt
  private async receiptInfo(orgUID: number): Promise<Record<string, unknown> | null> {
    const row = await this.db
      .read("Organisation.OrganisationTbl as Org")
      .select(
        "Org.Name as Name",
        "Org.BrandName as BrandName",
        "Org.Logo as Logo",
        "Org.GSTIN as GSTIN",
        "Org.MobileNumber as MobileNumber",
        "Org.EmailAddress as EmailAddress",
        "Org.ShortCode as ShortCode",
        "Org.OrgToken as OrgToken",
        "Addr.Line1 as Line1",
        "Addr.Line2 as Line2",
        "Addr.CityText as CityText",
        "Addr.StateText as StateText",
        "Addr.Pincode as Pincode"
      )
      .leftJoin("Organisation.OrgAddressTbl as Addr", (on) => {
        on.on("Addr.OrgUID", "Org.OrgUID").andOnVal("Addr.AddressType", "=", "Billing").andOnVal("Addr.IsDeleted", "=", 0).andOnVal("Addr.IsActive", "=", 1);
      })
      .where({ "Org.OrgUID": orgUID, "Org.IsDeleted": 0 })
      .first();
    return row ?? null;
  }
}
