import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ciSuccess } from "../../core/response/ci-response";
import { AdminPresignDto, AdminReplyDto, AssignDto, MergeDto, PriorityDto, QueueDto, StatusDto } from "./dto";
import { SupportAdminGuard, SupportAgent } from "./support-admin.guard";
import { Agent, SupportAdminService } from "./support-admin.service";

@ApiTags("Support Admin")
@ApiBearerAuth()
@UseGuards(SupportAdminGuard)
@Controller("api/admin/support")
export class SupportAdminController {
  constructor(private readonly admin: SupportAdminService) {}

  @Get("queue")
  async queue(@Query() dto: QueueDto) {
    return ciSuccess(await this.admin.queue(dto));
  }

  @Get("detail/:ticketUID")
  async detail(@Param("ticketUID", ParseIntPipe) ticketUID: number) {
    return ciSuccess(await this.admin.detail(ticketUID));
  }

  @Get("cannedResponses")
  async canned(@Query("moduleKey") moduleKey?: string) {
    return ciSuccess({ Data: await this.admin.canned(moduleKey) });
  }

  @Post("presignUpload")
  @HttpCode(HttpStatus.OK)
  async presign(@SupportAgent() agent: Agent, @Body() dto: AdminPresignDto) {
    return ciSuccess(await this.admin.presign(agent, dto));
  }

  @Post("reply")
  @HttpCode(HttpStatus.OK)
  async reply(@SupportAgent() agent: Agent, @Body() dto: AdminReplyDto) {
    return ciSuccess(await this.admin.reply(agent, dto), "Reply sent.");
  }

  @Post("assign")
  @HttpCode(HttpStatus.OK)
  async assign(@SupportAgent() agent: Agent, @Body() dto: AssignDto) {
    await this.admin.assign(agent, dto);
    return ciSuccess({}, "Ticket assigned.");
  }

  @Post("updateStatus")
  @HttpCode(HttpStatus.OK)
  async updateStatus(@SupportAgent() agent: Agent, @Body() dto: StatusDto) {
    await this.admin.updateStatus(agent, dto);
    return ciSuccess({}, "Status updated.");
  }

  @Post("updatePriority")
  @HttpCode(HttpStatus.OK)
  async updatePriority(@SupportAgent() agent: Agent, @Body() dto: PriorityDto) {
    await this.admin.updatePriority(agent, dto);
    return ciSuccess({}, "Priority updated.");
  }

  @Post("merge")
  @HttpCode(HttpStatus.OK)
  async merge(@SupportAgent() agent: Agent, @Body() dto: MergeDto) {
    await this.admin.merge(agent, dto);
    return ciSuccess({}, "Tickets merged.");
  }
}
