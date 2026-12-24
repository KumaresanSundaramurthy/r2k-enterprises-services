import { Module } from "@nestjs/common";
import { CommunicationRepository } from "../../libraries/communication/communication.repository";
import { ActivityLogController } from "./activity-log.controller";
import { ActivityLogRepository } from "./activity-log.repository";
import { ActivityLogService } from "./activity-log.service";

@Module({
  controllers: [ActivityLogController],
  providers: [ActivityLogService, ActivityLogRepository, CommunicationRepository],
})
export class ActivityLogModule {}
