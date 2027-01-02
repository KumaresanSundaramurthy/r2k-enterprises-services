import { Module } from "@nestjs/common";
import { SettingsLookupsRepository } from "../settings/settings-lookups.repository";
import { CustomerAttachmentService } from "./customer-attachment.service";
import { CustomerProfileRepository } from "./customer-profile.repository";
import { CustomerProfileService } from "./customer-profile.service";
import { CustomerCacheService } from "./customer-cache.service";
import { CustomerExportService } from "./customer-export.service";
import { CustomerGroupWriteService } from "./customer-group-write.service";
import { CustomerGroupsController } from "./customer-groups.controller";
import { CustomerGroupsRepository } from "./customer-groups.repository";
import { CustomerGroupsService } from "./customer-groups.service";
import { CustomerWriteService } from "./customer-write.service";
import { CustomersController } from "./customers.controller";
import { CustomersRepository } from "./customers.repository";
import { CustomersService } from "./customers.service";

@Module({
  controllers: [CustomersController, CustomerGroupsController],
  providers: [
    CustomersService,
    SettingsLookupsRepository,
    CustomerWriteService,
    CustomerProfileService,
    CustomerProfileRepository,
    CustomerCacheService,
    CustomerExportService,
    CustomerAttachmentService,
    CustomersRepository,
    CustomerGroupsService,
    CustomerGroupWriteService,
    CustomerGroupsRepository,
  ],
  exports: [CustomersRepository, CustomerGroupsRepository, CustomerCacheService, CustomerWriteService],
})
export class CustomersModule {}
