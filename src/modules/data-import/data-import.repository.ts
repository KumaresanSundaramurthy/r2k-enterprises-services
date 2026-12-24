import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

export interface ImportJobCreate {
  OrgUID: number;
  UserUID: number;
  Module: string;
  FileName: string;
  FilePath: string;
  TotalRows: number;
  DuplicateAction: string;
  Status: string;
}

export interface ImportJobUpdate {
  SuccessCount: number;
  SkippedCount: number;
  ErrorCount: number;
  ErrorDetails?: string;
  Status: string;
  CompletedOn: string;
}

@Injectable()
export class DataImportRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  async createJob(data: ImportJobCreate): Promise<number> {
    const [id] = await this.writer()("Security.ImportJobsTbl").insert(data);
    return Number(id);
  }

  async updateJob(importJobUID: number, data: ImportJobUpdate): Promise<void> {
    await this.writer()("Security.ImportJobsTbl").where("ImportJobUID", importJobUID).update(data);
  }

  async getHistory(orgUID: number) {
    return this.read("Security.ImportJobsTbl as j")
      .select(
        "j.ImportJobUID", "j.Module", "j.FileName", "j.Status", "j.TotalRows",
        "j.SuccessCount", "j.SkippedCount", "j.ErrorCount", "j.DuplicateAction",
        "j.CreatedOn", "j.CompletedOn",
        this.read.raw("TRIM(CONCAT(COALESCE(u.FirstName,''), ' ', COALESCE(u.LastName,''))) as ImportedBy")
      )
      .leftJoin("Users.UserTbl as u", "u.UserUID", "j.UserUID")
      .where("j.OrgUID", orgUID)
      .orderBy("j.CreatedOn", "desc")
      .limit(50);
  }

  async vendorExists(orgUID: number, name: string, mobile: string): Promise<boolean> {
    const q = this.read("Vendors.VendorTbl").where({ OrgUID: orgUID, Name: name, IsDeleted: 0 });
    if (mobile) q.where("MobileNumber", mobile);
    return !!(await q.first());
  }

  async productExists(orgUID: number, name: string): Promise<boolean> {
    return !!(await this.read("Products.ProductTbl").where({ OrgUID: orgUID, ItemName: name, IsDeleted: 0 }).first());
  }
}
