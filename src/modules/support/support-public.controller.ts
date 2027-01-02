import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { timingSafeEqual } from "crypto";
import * as jwt from "jsonwebtoken";
import { ciSuccess } from "../../core/response/ci-response";
import { PublicRateDto } from "./dto";
import { SupportCronService } from "./support-cron.service";
import { csatSecret } from "./support-notify.service";
import { SupportTicketService } from "./support-ticket.service";
import { Row, SupportRepository } from "./support.repository";
import { fail } from "./support.util";

/* No sign-in here: the scheduler has its own secret, and the rating link carries its own signed token. */
@ApiTags("Support Public")
@Controller("api/support")
export class SupportPublicController {
  constructor(
    private readonly cron: SupportCronService,
    private readonly tickets: SupportTicketService,
    private readonly repo: SupportRepository
  ) {}

  @Get("cron/housekeeping")
  async housekeepingGet(@Headers("authorization") header: string) {
    return this.housekeeping(header);
  }

  @Post("cron/housekeeping")
  @HttpCode(HttpStatus.OK)
  async housekeepingPost(@Headers("authorization") header: string) {
    return this.housekeeping(header);
  }

  @Get("public/rate")
  async ratingInfo(@Query("token") token: string) {
    const ticket = await this.ticketFor(token);
    return ciSuccess({ TicketNumber: ticket.TicketNumber, Subject: ticket.Subject, Status: ticket.Status, AlreadyRated: ticket.SatisfactionRating !== null });
  }

  @Post("public/rate")
  @HttpCode(HttpStatus.OK)
  async rate(@Body() dto: PublicRateDto) {
    const ticket = await this.ticketFor(dto.token);
    await this.tickets.saveRating(ticket, dto.rating, dto.comment, { uid: Number(ticket.CreatedByUserUID), scope: "TenantUser", type: "User", name: ticket.CreatedByName });
    return ciSuccess({}, "Thank you for your rating.");
  }

  private async housekeeping(header: string) {
    const expected = Buffer.from(`Bearer ${process.env.SUPPORT_CRON_TOKEN ?? ""}`);
    const given = Buffer.from(header ?? "");
    if (!process.env.SUPPORT_CRON_TOKEN || given.length !== expected.length || !timingSafeEqual(given, expected)) fail("Not authorised.", 401);
    return ciSuccess(await this.cron.run());
  }

  private async ticketFor(token: string): Promise<Row> {
    const secret = csatSecret();
    let claims: jwt.JwtPayload | null = null;
    try {
      if (secret) claims = jwt.verify(String(token ?? ""), secret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    } catch {
      claims = null;
    }
    if (claims?.purpose !== "support_csat") fail("This rating link is invalid or has expired.", 401);
    const ticket = await this.repo.ticket(Number(claims.ticketUID));
    if (!ticket || Number(ticket.CreatedByUserUID) !== Number(claims.userUID)) fail("Ticket not found.", 404);
    return ticket;
  }
}
