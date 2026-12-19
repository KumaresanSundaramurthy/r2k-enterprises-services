import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

export type RecipientType = "Customer" | "Vendor";

// One recipient's contact details (CI3 getCustomers / getVendors rows, only the fields used here)
export interface CommContact {
  UID: number;
  Name: string | null;
  CountryCode: string | null;
  MobileNumber: string | null;
  EmailAddress: string | null;
}

const PARTY_TABLES: Record<RecipientType, { table: string; uid: string }> = {
  Customer: { table: "Customers.CustomerTbl", uid: "CustomerUID" },
  Vendor: { table: "Vendors.VendorTbl", uid: "VendorUID" },
};

@Injectable()
export class CommunicationRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  // Active, not deleted recipients of the organisation among the given UIDs
  async findContacts(recipientType: RecipientType, orgUID: number, uids: number[]): Promise<CommContact[]> {
    const { table, uid } = PARTY_TABLES[recipientType];
    const rows: Record<string, string | null>[] = await this.read(`${table} as Party`)
      .select(`Party.${uid} as UID`, "Party.Name as Name", "Party.CountryCode as CountryCode", "Party.MobileNumber as MobileNumber", "Party.EmailAddress as EmailAddress")
      .where({ "Party.OrgUID": orgUID, "Party.IsDeleted": 0, "Party.IsActive": 1 })
      .whereIn(`Party.${uid}`, uids);
    return rows.map((row) => ({
      UID: Number(row.UID),
      Name: row.Name,
      CountryCode: row.CountryCode,
      MobileNumber: row.MobileNumber,
      EmailAddress: row.EmailAddress,
    }));
  }

  // Security.CommunicationLogTbl — one row per recipient attempted
  async insertLogs(logs: Record<string, unknown>[]): Promise<void> {
    if (logs.length === 0) return;
    await this.writer()("Security.CommunicationLogTbl").insert(logs);
  }

  /**
   * @param orgUID - Organisation UID
   * @param moduleUID - ModuleUID of the entity (103 = Invoice, etc.)
   * @param entityUID - TransUID or other entity PK
   * @returns Last 50 communication log rows for this entity, newest first
   */
  async getCommLog(orgUID: number, moduleUID: number, entityUID: number): Promise<Record<string, unknown>[]> {
    return this.read("Security.CommunicationLogTbl")
      .where({ OrgUID: orgUID, EntityUID: entityUID, ModuleUID: moduleUID })
      .select(
        "CommLogUID", "CommType", "SentType", "ReminderRuleUID",
        "RecipientName", "RecipientContact", "Subject",
        "Status", "SentBy", "SentOn"
      )
      .orderBy("CommLogUID", "desc")
      .limit(50);
  }

  /**
   * Paginated communication log for the whole org with optional filters.
   * @param orgUID
   * @param page  - 1-based
   * @param limit - rows per page
   * @param filter
   */
  async getCommLogPage(
    orgUID: number,
    page: number,
    limit: number,
    filter: { DateFrom?: string; DateTo?: string; CommType?: string; SentType?: string; Status?: string; Search?: string },
  ): Promise<{ Data: Record<string, unknown>[]; TotalCount: number }> {
    const base = this.read("Security.CommunicationLogTbl as CL")
      .leftJoin("Users.UserTbl as U", "CL.SentBy", "U.UserUID")
      .where({ "CL.OrgUID": orgUID });

    if (filter.DateFrom) base.where("CL.SentOn", ">=", filter.DateFrom + " 00:00:00");
    if (filter.DateTo)   base.where("CL.SentOn", "<=", filter.DateTo   + " 23:59:59");
    if (filter.CommType) base.where({ "CL.CommType": filter.CommType });
    if (filter.SentType) base.where({ "CL.SentType": filter.SentType });
    if (filter.Status)   base.where({ "CL.Status": filter.Status });
    if (filter.Search) {
      const like = `%${filter.Search}%`;
      base.whereRaw("(CL.RecipientContact LIKE ? OR CL.Subject LIKE ? OR CL.RecipientName LIKE ?)", [like, like, like]);
    }

    const countRow = await base.clone().count("CL.CommLogUID as cnt").first() as Record<string, unknown>;
    const total    = Number(countRow?.cnt ?? 0);

    const data = await base
      .select(
        "CL.CommLogUID", "CL.CommType", "CL.SentType",
        "CL.EntityUID",  "CL.EntityType", "CL.ModuleUID",
        "CL.RecipientName", "CL.RecipientContact",
        "CL.Subject", "CL.Status", "CL.SentOn",
        this.read.raw("CONCAT(COALESCE(U.FirstName,''), ' ', COALESCE(U.LastName,'')) as SentByName"),
      )
      .orderBy("CL.CommLogUID", "desc")
      .limit(limit)
      .offset((page - 1) * limit);

    return { Data: data as Record<string, unknown>[], TotalCount: total };
  }
}
