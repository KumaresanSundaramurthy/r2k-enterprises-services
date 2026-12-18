import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Query, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ErpSession } from "../../auth/decorators/erp-session.decorator";
import { ErpSessionGuard } from "../../auth/guards/erp-session.guard";
import { ErpSessionContext } from "../../auth/interfaces/erp-session.interface";
import { toInt } from "../../common/utils/php-compat";
import { CreateReminderDto, SendManualReminderDto, UpdateReminderDto } from "./dto/reminder.dto";
import { RemindersService } from "./reminders.service";

@ApiTags("Reminders")
@Controller("api/reminders")
export class RemindersController {
  constructor(private readonly service: RemindersService) {}

  @Get()
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "List all reminder rules for the org" })
  async list(@ErpSession() session: ErpSessionContext) {
    const orgUID = toInt(session.data.Org.OrgUID);
    const rules  = await this.service.listByOrg(orgUID);
    return { rules };
  }

  @Post()
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "Create a new reminder rule" })
  async create(@ErpSession() session: ErpSessionContext, @Body() dto: CreateReminderDto) {
    const orgUID  = toInt(session.data.Org.OrgUID);
    const userUID = toInt(session.data.User.UserUID);
    const ruleUID = await this.service.create(orgUID, dto, userUID);
    return { ReminderRuleUID: ruleUID };
  }

  @Put(":id")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "Update a reminder rule (name, offset, enabled, subject, body)" })
  async update(
    @ErpSession() session: ErpSessionContext,
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: UpdateReminderDto
  ) {
    const orgUID  = toInt(session.data.Org.OrgUID);
    const userUID = toInt(session.data.User.UserUID);
    await this.service.update(id, orgUID, {
      RuleName:    dto.RuleName,
      DayOffset:   dto.DayOffset,
      IsEnabled:   dto.IsEnabled,
      MailSubject: dto.MailSubject,
      MailBody:    dto.MailBody,
      MailFrom:    dto.MailFrom,
      MailCC:      dto.MailCC,
      MailBCC:     dto.MailBCC,
    }, userUID);
    return { ok: true };
  }

  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "Delete a reminder rule" })
  async remove(@ErpSession() session: ErpSessionContext, @Param("id", ParseIntPipe) id: number) {
    const orgUID = toInt(session.data.Org.OrgUID);
    await this.service.delete(id, orgUID);
    return { ok: true };
  }

  /* ── Manual preview (token replacement) ── */

  @Get("preview")
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "Return token-replaced subject + body for a manual template + invoice" })
  async preview(
    @ErpSession() session: ErpSessionContext,
    @Query("ruleUID", ParseIntPipe) ruleUID: number,
    @Query("transUID", ParseIntPipe) transUID: number
  ) {
    const orgUID = toInt(session.data.Org.OrgUID);
    return this.service.preview(orgUID, ruleUID, transUID);
  }

  /* ── Manual send ── */

  @Post("send-manual")
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(ErpSessionGuard)
  @ApiOperation({ summary: "Send a one-off manual reminder email for a specific invoice and log it" })
  async sendManual(@ErpSession() session: ErpSessionContext, @Body() dto: SendManualReminderDto) {
    const orgUID  = toInt(session.data.Org.OrgUID);
    const userUID = toInt(session.data.User.UserUID);
    await this.service.sendManual(orgUID, dto, userUID);
    return { ok: true };
  }

  /* ── External cron trigger ── */

  @Post("fire")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Trigger reminders cron — called by external scheduler (requires X-Cron-Secret header)" })
  async fire(@Headers("x-cron-secret") secret: string) {
    if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
      throw new UnauthorizedException("Invalid cron secret");
    }
    await this.service.fireAllReminders();
    return { ok: true, firedAt: new Date().toISOString() };
  }
}
