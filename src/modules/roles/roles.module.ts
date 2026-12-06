import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { SessionSyncModule } from "../session-sync/session-sync.module";
import { RolesController } from "./roles.controller";
import { RolesRepository } from "./roles.repository";
import { RolesService } from "./roles.service";

@Module({
  imports: [AuthModule, SessionSyncModule],
  controllers: [RolesController],
  providers: [RolesService, RolesRepository],
  exports: [RolesRepository],
})
export class RolesModule {}
