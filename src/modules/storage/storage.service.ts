import { Injectable } from "@nestjs/common";
import { uniqueUploadName } from "../../common/utils/upload-names";
import { OrgSettingsService } from "../../core/org/org-settings.service";
import { WriteContext } from "../../core/request/write-context";
import { CiValidationError } from "../../core/response/ci-response";
import { postInt, postIntList, postValue } from "../../core/utils/form-values";
import { CiFormValidator, validationErrorsText } from "../../core/validation/ci-form-validator";
import { AuditLogService } from "../../libraries/audit-log/audit-log.service";
import { FileUploadService } from "../../libraries/file-upload/file-upload.service";
import { StorageFilter, StorageRepository } from "./storage.repository";

type Form = Record<string, unknown>;

// CI3 Formvalidation_model::storageValidateForm. Short Name is required and limited to 25: the column is NOT NULL,
// unique and 25 characters long, so CI3's optional / 50-character short name was refused by the database.
const storageValidator = new CiFormValidator({
  StorageUID: { label: "Category UID", required: true, numeric: true },
  Name: { label: "Name", required: true, minLength: 3, maxLength: 100 },
  ShortName: { label: "Short Name", required: true, maxLength: 25 },
  StorageTypeUID: { label: "Storage Type", required: true, numeric: true },
});

// StorageTbl's unique indexes (on Name and on ShortName, across every org and deleted rows too)
const DUPLICATE_MESSAGES: Record<string, string> = {
  storagetbl_unique: "A storage with this Name already exists.",
  storagetbl_unique_1: "A storage with this Short Name already exists.",
};

/** Storage page of CI3 (Storage controller): the org's storage locations (racks, shelves, ...) products are kept in. */
@Injectable()
export class StorageService {
  constructor(
    private readonly repo: StorageRepository,
    private readonly orgSettings: OrgSettingsService,
    private readonly fileUpload: FileUploadService,
    private readonly audit: AuditLogService
  ) {}

  // index — whether storage is enabled (CI3 sent the user to the dashboard when not), the storage types and page 1
  async getPageData(orgUID: number) {
    const settings = await this.orgSettings.get(orgUID);
    const [types, page] = await Promise.all([this.repo.types(), this.getPage(orgUID, 1, settings.RowLimit, {})]);
    return { EnableStorage: settings.EnableStorage === 1, StorageTypeInfo: types, ...page };
  }

  // getStorageList — one page; the CI3 JS builds the rows and pagination from Data / TotalCount
  async getPage(orgUID: number, pageNo: number, rowLimit: number | undefined, filter: StorageFilter) {
    const limit = await this.orgSettings.resolveRowLimit(orgUID, rowLimit);
    const page = Math.max(1, pageNo);
    const [rows, total] = await Promise.all([this.repo.list(orgUID, filter, limit, (page - 1) * limit), this.repo.count(orgUID, filter)]);
    return { Data: rows, TotalCount: total, PageNo: page, RowLimit: limit };
  }

  // getAllStorage — every storage of the org (CI3 rendered the product page's storage filter; it listed every org's)
  async getAll(orgUID: number) {
    await this.orgSettings.get(orgUID);
    return { Message: "Retrieved Successfully", Storage: await this.repo.list(orgUID, {}) };
  }

  // addStorageData / updateStorageData
  async save(ctx: WriteContext, form: Form, image: Express.Multer.File | undefined, isUpdate: boolean) {
    // Name and type are required even when not posted (CI3 only checked fields that were posted)
    const errors = storageValidator.validate({ Name: "", ShortName: "", StorageTypeUID: "", ...form });
    if (Object.keys(errors).length > 0) throw new CiValidationError(validationErrorsText(errors));

    const storageUID = isUpdate ? postInt(form, "StorageUID") : 0;
    // CI3 updated by StorageUID alone, so any org's storage could be changed (and moved into the caller's org)
    if (isUpdate && (await this.repo.existing(ctx.orgUID, [storageUID])).length === 0) throw new CiValidationError("Storage not found.");

    const name = String(postValue(form, "Name") ?? "").trim();
    const shortName = String(postValue(form, "ShortName") ?? "").trim();
    const description = String(postValue(form, "Description") ?? "").trim() || null;
    const row: Form = {
      Name: name,
      ShortName: shortName,
      StorageTypeUID: postInt(form, "StorageTypeUID"),
      Description: description,
      UpdatedBy: ctx.userUID,
    };
    if (isUpdate && postValue(form, "ImageRemoved")) row.Image = null;

    let uid: number;
    try {
      uid = isUpdate
        ? (await this.repo.update(ctx.orgUID, [storageUID], row), storageUID)
        : await this.repo.insert({ ...row, OrgUID: ctx.orgUID, CreatedBy: ctx.userUID });
    } catch (err) {
      const index = /for key '(?:[^.']*\.)?([^']+)'/.exec((err as { sqlMessage?: string }).sqlMessage ?? "")?.[1] ?? "";
      if ((err as { code?: string }).code === "ER_DUP_ENTRY" && DUPLICATE_MESSAGES[index]) throw new CiValidationError(DUPLICATE_MESSAGES[index]);
      throw err;
    }

    // fileUploadService — products/storage/images/<name>_<uniqid>.<ext>, stored as "/<path>"
    if (image) {
      const upload = await this.fileUpload.upload(`products/storage/images/${uniqueUploadName(image.originalname)}`, image.buffer, image.mimetype);
      await this.repo.update(ctx.orgUID, [uid], { Image: "/" + upload.Path });
    }

    await this.audit.log(ctx, {
      action: isUpdate ? "UPDATE_STORAGE" : "CREATE_STORAGE",
      entityType: "Storage",
      entityUID: uid,
      entityRef: name,
      summary: `${isUpdate ? "Updated" : "Created"} storage ${name}`,
      module: "Storage",
      category: "MASTER",
      newValues: row,
    });
    return { Message: isUpdate ? "Updated Successfully" : "Created Successfully", StorageUID: uid, ...(await this.listAfterChange(ctx.orgUID, form)) };
  }

  // deleteStorageDetails / deleteBulkStorage — refused while products are kept in any of them
  async delete(ctx: WriteContext, form: Form, bulk: boolean) {
    const storageUIDs = bulk ? postIntList(form, "StorageUIDs") : [postInt(form, "StorageUID")].filter((uid) => uid > 0);
    if (storageUIDs.length === 0) throw new CiValidationError("Storage Information is Missing to Delete");
    // Only the org's own storages (CI3 deleted by StorageUID alone)
    const found = await this.repo.existing(ctx.orgUID, storageUIDs);
    if (found.length !== storageUIDs.length) throw new CiValidationError("Storage not found.");
    if (await this.repo.hasProducts(ctx.orgUID, storageUIDs)) throw new CiValidationError("Storage is linked to Product.");

    await this.repo.update(ctx.orgUID, storageUIDs, { IsDeleted: 1, UpdatedBy: ctx.userUID });
    await this.audit.log(ctx, {
      action: bulk ? "BULK_DELETE_STORAGE" : "DELETE_STORAGE",
      entityType: "Storage",
      entityUID: bulk ? 0 : storageUIDs[0],
      entityRef: storageUIDs.join(","),
      summary: bulk ? `Bulk deleted ${storageUIDs.length} storage(s)` : `Deleted storage #${storageUIDs[0]}`,
      module: "Storage",
      category: "MASTER",
      oldValues: { deletedUIDs: storageUIDs },
    });
    return { Message: "Deleted Successfully", ...(await this.listAfterChange(ctx.orgUID, form)) };
  }

  // renderStorageList after a change — the posted page (RowLimit / PageNo / Filter) refreshed
  private async listAfterChange(orgUID: number, form: Form) {
    const page = await this.getPage(orgUID, postInt(form, "PageNo") || 1, postInt(form, "RowLimit") || undefined, StorageService.filterOf(form.Filter));
    return { Data: page.Data, TotalCount: page.TotalCount, PageNo: page.PageNo, RowLimit: page.RowLimit };
  }

  // Filter posted as JSON (or an object)
  private static filterOf(value: unknown): StorageFilter {
    let raw: unknown = value;
    if (typeof value === "string") {
      try {
        raw = JSON.parse(value);
      } catch {
        raw = {};
      }
    }
    if (!raw || typeof raw !== "object") return {};
    const filter = raw as Record<string, unknown>;
    const types = Array.isArray(filter.StorageType) ? filter.StorageType : filter.StorageType !== undefined ? [filter.StorageType] : [];
    return {
      SearchAllData: typeof filter.SearchAllData === "string" ? filter.SearchAllData : undefined,
      StorageType: types.map((type) => parseInt(String(type), 10)).filter((type) => !Number.isNaN(type)),
    };
  }
}
