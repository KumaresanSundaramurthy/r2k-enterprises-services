import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { SupportAdminController } from "./support-admin.controller";
import { SupportAdminService } from "./support-admin.service";
import { SupportCronService } from "./support-cron.service";
import { SupportNotifyService } from "./support-notify.service";
import { SupportPublicController } from "./support-public.controller";
import { SupportStorageService } from "./support-storage.service";
import { SupportTicketService } from "./support-ticket.service";
import { SupportController } from "./support.controller";
import { SupportRepository } from "./support.repository";

@Module({
  imports: [AuthModule],
  controllers: [SupportController, SupportAdminController, SupportPublicController],
  providers: [SupportRepository, SupportStorageService, SupportNotifyService, SupportTicketService, SupportAdminService, SupportCronService],
})
export class SupportModule {}
