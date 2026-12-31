import { Global, Module } from "@nestjs/common";
import { GlobalDataRepository } from "./global-data.repository";

/** Global MongoDB repository for exact 1:1 `Global.*`, `Modules.*`, and `Organisation.*TypeTbl` collections. */
@Global()
@Module({
  providers: [GlobalDataRepository],
  exports: [GlobalDataRepository],
})
export class GlobalDataModule {}
