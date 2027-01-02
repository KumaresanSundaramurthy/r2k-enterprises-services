import { Injectable, Logger } from "@nestjs/common";
import { Knex } from "knex";
import { SupportNotifyService } from "./support-notify.service";
import { SupportStorageService } from "./support-storage.service";
import { SupportTicketService } from "./support-ticket.service";
import { ATTACHMENTS, PRESIGN_LOG, TICKETS } from "./support.constants";
import { Row, SupportRepository, SYSTEM } from "./support.repository";

const BATCH = 50;
const IDLE = "GREATEST(ResolvedOn, COALESCE(LastReplyOn, ResolvedOn)) <= UTC_TIMESTAMP() - INTERVAL ? DAY";

/* Reminders, auto-close, missed deadlines and file clean-up. Safe to run as often as you like. */
@Injectable()
export class SupportCronService {
  private readonly logger = new Logger(SupportCronService.name);

  constructor(
    private readonly repo: SupportRepository,
    private readonly tickets: SupportTicketService,
    private readonly storage: SupportStorageService,
    private readonly notify: SupportNotifyService
  ) {}

  async run(): Promise<Record<string, number>> {
    return {
      autoClosed: await this.step("autoClose", () => this.autoClose()),
      reminded: await this.step("remind", () => this.remindResolved()),
      nudged: await this.step("nudge", () => this.nudgeWaiting()),
      breached: await this.step("breach", () => this.flagBreaches()),
      purged: await this.step("purge", () => this.purgeDeleted()),
      orphansRemoved: await this.step("orphans", () => this.removeAbandoned()),
    };
  }

  // One failing check must not stop the others
  private async step(name: string, work: () => Promise<number>): Promise<number> {
    try {
      return await work();
    } catch (err) {
      this.logger.error(`Support housekeeping "${name}" failed: ${(err as Error).stack}`);
      return -1;
    }
  }

  private open(): Knex.QueryBuilder {
    return this.repo.write(TICKETS).where({ IsDeleted: 0 }).limit(BATCH);
  }

  // Marks the row first, so two overlapping runs cannot send the same email twice
  private async claim(ticket: Row, column: string): Promise<boolean> {
    const changed = await this.repo.write(TICKETS).where({ TicketUID: ticket.TicketUID }).whereNull(column).update({ [column]: this.repo.utcNow() });
    return changed === 1;
  }

  private async autoClose(): Promise<number> {
    const rows: Row[] = await this.open().where({ Status: "Resolved" }).whereRaw(IDLE, [7]);
    let closed = 0;
    for (const row of rows) {
      const done = await this.repo.transaction(async (trx) => {
        const ticket = await this.repo.lockTicket(Number(row.TicketUID), trx);
        if (ticket?.Status !== "Resolved") return false;
        await this.tickets.setStatus(ticket, SYSTEM, "Closed", {}, trx);
        await this.repo.addMessage(ticket, SYSTEM, "Closed automatically after 7 days without a reply.", false, trx);
        return true;
      });
      if (!done) continue;
      closed++;
      await this.notify.toCreator(row, "Your ticket is closed", ["It was closed after 7 days without a reply."], { ratingLink: true });
    }
    return closed;
  }

  private async remindResolved(): Promise<number> {
    const rows: Row[] = await this.open().where({ Status: "Resolved" }).whereNull("ReminderSentOn").whereRaw(IDLE, [5]);
    let sent = 0;
    for (const row of rows) {
      if (!(await this.claim(row, "ReminderSentOn"))) continue;
      await this.notify.toCreator(row, "Your ticket will close soon", ["Your ticket will automatically close in 2 days unless you reply."]);
      sent++;
    }
    return sent;
  }

  private async nudgeWaiting(): Promise<number> {
    const rows: Row[] = await this.open()
      .where({ Status: "WaitingOnUser" })
      .whereNull("WaitingNudgeSentOn")
      .whereRaw("GREATEST(StatusChangedOn, COALESCE(LastReplyOn, StatusChangedOn)) <= UTC_TIMESTAMP() - INTERVAL 5 DAY");
    let sent = 0;
    for (const row of rows) {
      if (!(await this.claim(row, "WaitingNudgeSentOn"))) continue;
      await this.notify.toCreator(row, "We are waiting for your reply", ["We are waiting for your reply so we can continue helping with this ticket."]);
      sent++;
    }
    return sent;
  }

  private async flagBreaches(): Promise<number> {
    const checks = [
      { column: "FirstResponseBreachedOn", due: "FirstResponseDueOn", label: "First response", onlyUnanswered: true },
      { column: "ResolutionBreachedOn", due: "ResolutionDueOn", label: "Resolution", onlyUnanswered: false },
    ];
    let count = 0;
    for (const check of checks) {
      const query = this.open().whereNotIn("Status", ["Resolved", "Closed"]).whereNull(check.column).whereRaw("?? < UTC_TIMESTAMP()", [check.due]);
      if (check.onlyUnanswered) query.whereNull("FirstRespondedOn");
      for (const row of (await query) as Row[]) {
        if (!(await this.claim(row, check.column))) continue;
        await this.repo.addEvent(Number(row.TicketUID), SYSTEM, "SlaBreached", null, check.label);
        await this.notify.toSupport(row, `${check.label} deadline missed`, []);
        count++;
      }
    }
    return count;
  }

  private async purgeDeleted(): Promise<number> {
    const rows: Row[] = await this.repo.write(ATTACHMENTS)
      .where({ IsDeleted: 1 })
      .whereNull("PurgedFromR2On")
      .whereRaw("UpdatedOn <= UTC_TIMESTAMP() - INTERVAL 90 DAY")
      .limit(BATCH);
    let purged = 0;
    for (const row of rows) {
      if (!(await this.storage.remove(row.FilePath))) continue;
      await this.repo.write(ATTACHMENTS).where({ AttachUID: row.AttachUID }).update({ PurgedFromR2On: this.repo.utcNow() });
      purged++;
    }
    return purged;
  }

  // Files uploaded more than a day ago that were never attached to a ticket
  private async removeAbandoned(): Promise<number> {
    const logs: Row[] = await this.repo.write(PRESIGN_LOG)
      .whereNull("CleanedOn")
      .whereRaw("CreatedOn <= UTC_TIMESTAMP() - INTERVAL 24 HOUR")
      .limit(BATCH);
    let removed = 0;
    for (const log of logs) {
      const keys: string[] = typeof log.ObjectKeys === "string" ? JSON.parse(log.ObjectKeys) : log.ObjectKeys;
      const attached: Row[] = keys.length ? await this.repo.write(ATTACHMENTS).select("FilePath").whereIn("FilePath", keys) : [];
      const used = new Set(attached.map((row) => row.FilePath));
      let complete = true;
      for (const key of keys.filter((item) => !used.has(item))) {
        if (await this.storage.remove(key)) removed++;
        else complete = false;
      }
      if (complete) await this.repo.write(PRESIGN_LOG).where({ LogUID: log.LogUID }).update({ CleanedOn: this.repo.utcNow() });
    }
    return removed;
  }
}
