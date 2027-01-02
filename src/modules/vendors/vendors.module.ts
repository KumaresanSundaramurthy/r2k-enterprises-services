import { Module } from "@nestjs/common";
import { SettingsLookupsRepository } from "../settings/settings-lookups.repository";
import { VendorAttachmentService } from "./vendor-attachment.service";
import { VendorCacheService } from "./vendor-cache.service";
import { VendorExportService } from "./vendor-export.service";
import { VendorGroupWriteService } from "./vendor-group-write.service";
import { VendorGroupsController } from "./vendor-groups.controller";
import { VendorGroupsRepository } from "./vendor-groups.repository";
import { VendorGroupsService } from "./vendor-groups.service";
import { VendorProfileRepository } from "./vendor-profile.repository";
import { VendorProfileService } from "./vendor-profile.service";
import { VendorWriteService } from "./vendor-write.service";
import { VendorsController } from "./vendors.controller";
import { VendorsRepository } from "./vendors.repository";
import { VendorsService } from "./vendors.service";

@Module({
  controllers: [VendorsController, VendorGroupsController],
  providers: [
    VendorsService,
    SettingsLookupsRepository,
    VendorWriteService,
    VendorProfileService,
    VendorProfileRepository,
    VendorCacheService,
    VendorExportService,
    VendorAttachmentService,
    VendorsRepository,
    VendorGroupsService,
    VendorGroupWriteService,
    VendorGroupsRepository,
  ],
  exports: [VendorsRepository, VendorGroupsRepository, VendorCacheService, VendorWriteService],
})
export class VendorsModule {}
