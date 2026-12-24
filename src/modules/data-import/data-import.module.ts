import { Module } from "@nestjs/common";
import { CustomersModule } from "../customers/customers.module";
import { VendorsModule } from "../vendors/vendors.module";
import { ProductMasterModule } from "../products/product-master.module";
import { DataImportController } from "./data-import.controller";
import { DataImportRepository } from "./data-import.repository";
import { DataImportService } from "./data-import.service";

@Module({
  imports: [CustomersModule, VendorsModule, ProductMasterModule],
  controllers: [DataImportController],
  providers: [DataImportRepository, DataImportService],
})
export class DataImportModule {}
