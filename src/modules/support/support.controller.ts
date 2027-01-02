import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import { ErpSession } from "../../auth/decorators/erp-session.decorator";
import { AllowSessionGates, ErpSessionGuard } from "../../auth/guards/erp-session.guard";
import { ErpSessionContext } from "../../auth/interfaces/erp-session.interface";
import { toInt } from "../../common/utils/php-compat";
import { ciSuccess } from "../../core/response/ci-response";
import { CreateTicketDto, ListDto, PresignDto, RateDto, ReplyDto, StatusDto } from "./dto";
import { MAX_FILE_BYTES } from "./support.constants";
import { SupportTicketService, TenantCaller } from "./support-ticket.service";

// Who is calling comes only from the signed-in session, never from the request
function callerOf(session: ErpSessionContext): TenantCaller {
  const { User, Org } = session.data;
  return {
    orgUID: toInt(Org.OrgUID),
    orgName: String(Org.OrgName ?? ""),
    branchUID: toInt(Org.BranchUID ?? 0),
    userUID: toInt(User.UserUID),
    isSuperAdmin: toInt(User.RoleUID ?? 0) === 1,
    name: [User.FirstName, User.LastName].filter(Boolean).join(" ").trim() || User.UserName,
    email: String(User.EmailAddress ?? "").trim(),
  };
}

// Open to expired and unpaid accounts so they can ask for billing help
@ApiTags("Support")
@ApiBearerAuth()
@UseGuards(ErpSessionGuard)
@AllowSessionGates("expiredSubscription", "pendingPayment")
@Controller("api/support")
export class SupportController {
  constructor(private readonly tickets: SupportTicketService) {}

  @Post("presignUpload")
  @HttpCode(HttpStatus.OK)
  async presign(@ErpSession() session: ErpSessionContext, @Body() dto: PresignDto) {
    return ciSuccess(await this.tickets.presign(callerOf(session), dto));
  }

  @Post("upload")
  @HttpCode(HttpStatus.OK)
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  async upload(@ErpSession() session: ErpSessionContext, @UploadedFile() file?: Express.Multer.File) {
    return ciSuccess(await this.tickets.upload(callerOf(session), file));
  }

  @Get("list")
  async list(@ErpSession() session: ErpSessionContext, @Query() dto: ListDto) {
    return ciSuccess(await this.tickets.list(callerOf(session), dto));
  }

  @Get("stats")
  async stats(@ErpSession() session: ErpSessionContext) {
    return ciSuccess(await this.tickets.stats(callerOf(session)));
  }

  @Get("detail/:ticketUID")
  async detail(@ErpSession() session: ErpSessionContext, @Param("ticketUID", ParseIntPipe) ticketUID: number) {
    return ciSuccess(await this.tickets.detail(callerOf(session), ticketUID));
  }

  @Post("create")
  @HttpCode(HttpStatus.OK)
  async create(@ErpSession() session: ErpSessionContext, @Body() dto: CreateTicketDto) {
    return ciSuccess(await this.tickets.create(callerOf(session), dto), "Ticket created.");
  }

  @Post("reply")
  @HttpCode(HttpStatus.OK)
  async reply(@ErpSession() session: ErpSessionContext, @Body() dto: ReplyDto) {
    return ciSuccess(await this.tickets.reply(callerOf(session), dto), "Reply sent.");
  }

  @Post("updateStatus")
  @HttpCode(HttpStatus.OK)
  async updateStatus(@ErpSession() session: ErpSessionContext, @Body() dto: StatusDto) {
    return ciSuccess(await this.tickets.updateStatus(callerOf(session), dto), "Status updated.");
  }

  @Post("rate")
  @HttpCode(HttpStatus.OK)
  async rate(@ErpSession() session: ErpSessionContext, @Body() dto: RateDto) {
    await this.tickets.rate(callerOf(session), dto);
    return ciSuccess({}, "Thank you for your rating.");
  }
}
