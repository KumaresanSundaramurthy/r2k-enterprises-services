import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { WebsiteVisitorsController } from "./website-visitors.controller";
import { WebsiteVisitorsRepository } from "./website-visitors.repository";
import { WebsiteVisitorsService } from "./website-visitors.service";

@Module({
  imports: [AuthModule],
  controllers: [WebsiteVisitorsController],
  providers: [WebsiteVisitorsRepository, WebsiteVisitorsService],
})
export class WebsiteVisitorsModule {}
