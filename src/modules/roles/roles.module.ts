import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { SessionSyncModule } from "../session-sync/session-sync.module";
import { PageActionsTempController } from "./page-actions-temp.controller";
import { RolesController } from "./roles.controller";
import { RolesRepository } from "./roles.repository";
import { RolesService } from "./roles.service";

/* TEMP: PageActionsTempController — remove when Redis role-module-actions cache is implemented */
@Module({
  imports: [AuthModule, SessionSyncModule],
  controllers: [RolesController, PageActionsTempController],
  providers: [RolesService, RolesRepository],
  exports: [RolesRepository],
})
export class RolesModule {}
