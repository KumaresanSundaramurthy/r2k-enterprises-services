import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { TrackVisitDto } from "./dto/track-visit.dto";
import { DailyReportResult, WebsiteVisitorsService } from "./website-visitors.service";

@ApiTags("Launch (Public)")
@Controller("api/launch")
export class WebsiteVisitorsController {
  private readonly logger = new Logger(WebsiteVisitorsController.name);

  constructor(private readonly visitors: WebsiteVisitorsService) {}

  @Post("track-visit")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Store one public website visit (called by CI3 visitor_tracker.js)" })
  async trackVisit(
    @Body() dto: TrackVisitDto,
    @Req() req: Request
  ): Promise<{ ok: boolean }> {
    try {
      await this.visitors.trackVisit(dto, req);
    } catch (err) {
      // Never break the public website because analytics storage failed.
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.error(`trackVisit failed: ${error.message}`, error.stack);
    }
    return { ok: true };
  }

  @Post("visitor-report")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Send yesterday's website visitor report to billing_seller.json email (cron-job.org; Authorization: Bearer <PUBLIC_SERVICE_TOKEN>)",
  })
  async visitorReportPost(
    @Headers("authorization") authHeader: string | undefined,
    @Query("date") date?: string,
    @Query("dryRun") dryRun?: string
  ): Promise<DailyReportResult> {
    return this.handleVisitorReport(authHeader, date, dryRun);
  }

  @Get("visitor-report")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "GET alias for the daily visitor report cron trigger" })
  async visitorReportGet(
    @Headers("authorization") authHeader: string | undefined,
    @Query("date") date?: string,
    @Query("dryRun") dryRun?: string
  ): Promise<DailyReportResult> {
    return this.handleVisitorReport(authHeader, date, dryRun);
  }

  private async handleVisitorReport(
    authHeader: string | undefined,
    date?: string,
    dryRun?: string
  ): Promise<DailyReportResult> {
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token || !this.visitors.isReportTokenValid(token)) {
      throw new UnauthorizedException("Invalid token");
    }
    const isDryRun = dryRun === "1" || dryRun === "true";
    return this.visitors.sendDailyReport(date, isDryRun);
  }
}
