import { Module } from "@nestjs/common";
import { VendorAttachmentService } from "./vendor-attachment.service";
import { VendorCacheService } from "./vendor-cache.service";
import { VendorGroupWriteService } from "./vendor-group-write.service";
import { VendorGroupsController } from "./vendor-groups.controller";
import { VendorGroupsRepository } from "./vendor-groups.repository";
import { VendorGroupsService } from "./vendor-groups.service";
import { VendorProfileRepository } from "./vendor-profile.repository";
import { VendorProfileService } from "./vendor-profile.service";
import { VendorTranslationService } from "./vendor-translation.service";
import { VendorWriteService } from "./vendor-write.service";
import { VendorsController } from "./vendors.controller";
import { VendorsRepository } from "./vendors.repository";
import { VendorsService } from "./vendors.service";

@Module({
  controllers: [VendorsController, VendorGroupsController],
  providers: [
    VendorsService,
    VendorWriteService,
    VendorProfileService,
    VendorProfileRepository,
    VendorCacheService,
    VendorAttachmentService,
    VendorTranslationService,
    VendorsRepository,
    VendorGroupsService,
    VendorGroupWriteService,
    VendorGroupsRepository,
  ],
  exports: [VendorsRepository, VendorGroupsRepository, VendorCacheService, VendorWriteService],
})
export class VendorsModule {}
