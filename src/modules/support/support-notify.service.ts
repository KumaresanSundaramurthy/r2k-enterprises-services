import { Injectable, Logger } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import { MailService } from "../../common/mail/mail.service";
import { escapeHtml } from "../../common/utils/php-compat";
import { readSupportEmail } from "./support.util";
import { NotificationService } from "../../libraries/notification/notification.service";
import { Row } from "./support.repository";

const FOOTER = "Please reply inside R2K ERP (profile menu → Support Tickets). Replies to this email are not monitored.";

// The rating link has its own secret; the sign-in key must never sign it
export function csatSecret(): string {
  const secret = process.env.SUPPORT_CSAT_SECRET || "";
  return secret && secret !== process.env.JWT_KEY ? secret : "";
}

/* Emails and in-app notices. A failure here is logged and never undoes the ticket action. */
@Injectable()
export class SupportNotifyService {
  private readonly logger = new Logger(SupportNotifyService.name);

  constructor(
    private readonly mail: MailService,
    private readonly notifications: NotificationService
  ) {}

  async toCreator(ticket: Row, title: string, lines: string[], options: { inApp?: boolean; ratingLink?: boolean } = {}): Promise<void> {
    const link = options.ratingLink ? this.ratingLink(ticket) : "";
    await this.send(String(ticket.CreatedByEmail ?? ""), String(ticket.CreatedByName ?? ""), ticket, title, lines, link);
    if (!options.inApp) return;
    try {
      await this.notifications.notify(Number(ticket.OrgUID), Number(ticket.CreatedByUserUID), title, `${ticket.TicketNumber}: ${ticket.Subject}`.slice(0, 255), "support", Number(ticket.TicketUID));
    } catch (err) {
      this.logger.error(`In-app notice for ${ticket.TicketNumber} failed: ${(err as Error).message}`);
    }
  }

  async toSupport(ticket: Row, title: string, lines: string[]): Promise<void> {
    const details = [`Organisation: ${ticket.OrgName} (${ticket.OrgUID})`, `From: ${ticket.CreatedByName}`, `Priority: ${ticket.Priority}`, `Module: ${ticket.ModuleKey}`];
    await this.send(await readSupportEmail((message) => this.logger.error(`Support inbox could not be read: ${message}`)), "R2K Support", ticket, title, [...details, ...lines], "");
  }

  private async send(to: string, name: string, ticket: Row, title: string, lines: string[], link: string): Promise<void> {
    if (!to) {
      this.logger.warn(`No recipient for "${title}" on ${ticket.TicketNumber}`);
      return;
    }
    const heading = `[${ticket.TicketNumber}] ${title}`;
    const html = [
      `<h3>${escapeHtml(heading)}</h3>`,
      `<p><b>${escapeHtml(String(ticket.Subject))}</b></p>`,
      ...lines.map((line) => `<p style="white-space:pre-wrap">${escapeHtml(line)}</p>`),
      link ? `<p><a href="${escapeHtml(link)}">Rate our support</a></p>` : "",
      `<p style="color:#777;font-size:12px">${escapeHtml(FOOTER)}</p>`,
    ].join("");
    try {
      await this.mail.send(to, name.replace(/["<>]/g, ""), heading, html);
    } catch (err) {
      this.logger.error(`Email "${heading}" failed: ${(err as Error).message}`);
    }
  }

  private ratingLink(ticket: Row): string {
    const base = (process.env.SUPPORT_WEB_URL || "").replace(/\/+$/, "");
    const secret = csatSecret();
    if (!base || !secret || ticket.SatisfactionRating) return "";
    const token = jwt.sign({ purpose: "support_csat", ticketUID: Number(ticket.TicketUID), userUID: Number(ticket.CreatedByUserUID) }, secret, { expiresIn: "14d", algorithm: "HS256" });
    return `${base}/support/feedback?token=${encodeURIComponent(token)}`;
  }
}
