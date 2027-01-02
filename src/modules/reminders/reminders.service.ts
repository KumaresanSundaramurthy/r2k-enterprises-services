import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { MailService } from "../../common/mail/mail.service";
import { buildReminderEmail, renderTemplate, ReminderTokenData } from "./reminder-email";
import { RemindersRepository, ReminderRule, InvoiceForPreview } from "./reminders.repository";
import { SendManualReminderDto } from "./dto/reminder.dto";
import { ReminderJobData } from "./reminders.worker";

@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);

  constructor(
    private readonly repo: RemindersRepository,
    private readonly mail: MailService,
    @InjectQueue("reminders") private readonly queue: Queue,
  ) {}

  /**
   * @param orgUID - Organisation UID
   * @returns All reminder rules for the org
   */
  listByOrg(orgUID: number): Promise<ReminderRule[]> {
    return this.repo.listByOrg(orgUID);
  }

  /**
   * @param orgUID - Organisation UID
   * @param data - Rule fields
   * @param createdBy - Actor UserUID
   * @returns Inserted ReminderRuleUID
   */
  async create(
    orgUID: number,
    data: { RuleName: string; TriggerType?: string; DayOffset: number; MailSubject?: string; MailBody?: string; MailFrom?: string; MailCC?: string; MailBCC?: string },
    createdBy: number
  ): Promise<number> {
    const isManual  = data.TriggerType === "manual";
    const sortOrder = await this.repo.nextSortOrder(orgUID);
    return this.repo.create({
      OrgUID: orgUID,
      RuleName: data.RuleName,
      Type: isManual ? "Manual" : "Automatic",
      TriggerType: isManual ? null : "invoice_due_date",
      DayOffset: isManual ? 0 : data.DayOffset,
      /* Manual templates are always "ready"; automated rules start disabled until toggled on */
      IsEnabled: isManual ? 1 : 0,
      SortOrder: sortOrder,
      CreatedBy: createdBy,
      MailSubject: data.MailSubject ?? null,
      MailBody: data.MailBody ?? null,
      MailFrom: data.MailFrom ?? null,
      MailCC: data.MailCC ?? null,
      MailBCC: data.MailBCC ?? null,
    });
  }

  /**
   * @param id - ReminderRuleUID
   * @param orgUID - Organisation UID
   * @param patch - Fields to update
   * @param updatedBy - Actor UserUID
   */
  async update(
    id: number,
    orgUID: number,
    patch: { RuleName?: string; DayOffset?: number; IsEnabled?: boolean; MailSubject?: string; MailBody?: string; MailFrom?: string; MailCC?: string; MailBCC?: string },
    updatedBy: number
  ): Promise<void> {
    await this.repo.update(id, orgUID, {
      ...(patch.RuleName    !== undefined && { RuleName:    patch.RuleName }),
      ...(patch.DayOffset   !== undefined && { DayOffset:   patch.DayOffset }),
      ...(patch.IsEnabled   !== undefined && { IsEnabled:   patch.IsEnabled ? 1 : 0 }),
      ...(patch.MailSubject !== undefined && { MailSubject: patch.MailSubject || null }),
      ...(patch.MailBody    !== undefined && { MailBody:    patch.MailBody    || null }),
      ...(patch.MailFrom    !== undefined && { MailFrom:    patch.MailFrom    || null }),
      ...(patch.MailCC      !== undefined && { MailCC:      patch.MailCC      || null }),
      ...(patch.MailBCC     !== undefined && { MailBCC:     patch.MailBCC     || null }),
      UpdatedBy: updatedBy,
    });
  }

  /**
   * @param id - ReminderRuleUID
   * @param orgUID - Organisation UID
   */
  delete(id: number, orgUID: number): Promise<void> {
    return this.repo.delete(id, orgUID);
  }

  /**
   * Return token-replaced subject and body for a manual template + specific invoice.
   * @param orgUID - Organisation UID
   * @param ruleUID - ReminderRuleUID (must be Type='Manual')
   * @param transUID - Invoice TransUID
   * @returns Replaced subject, body, recipients, and customer info
   */
  async preview(orgUID: number, ruleUID: number, transUID: number): Promise<{
    MailSubject: string;
    MailBody:    string;
    MailFrom:    string | null;
    MailCC:      string | null;
    MailBCC:     string | null;
    ToEmail:     string;
    ToName:      string;
  }> {
    const rule = await this.repo.findById(orgUID, ruleUID);
    if (!rule || rule.Type !== "Manual") throw new NotFoundException("Template not found");

    const inv = await this.repo.fetchInvoiceForPreview(orgUID, transUID);
    if (!inv) throw new NotFoundException("Invoice not found");

    const tokenData: ReminderTokenData = {
      CustomerName: String(inv.CustomerName ?? "Customer"),
      InvoiceNo:    inv.UniqueNumber,
      InvoiceDate:  this.formatDate(inv.TransDate),
      DueDate:      this.formatDate(inv.DueDate),
      DueAmount:    this.formatAmount(Number(inv.BalanceAmount)),
      CompanyName:  inv.OrgName || "Your Company",
    };

    /* Return only token-replaced content — the email wrapper is applied at send time */
    const subject = renderTemplate(rule.MailSubject ?? "", tokenData);
    const body    = renderTemplate(rule.MailBody    ?? "", tokenData);

    return {
      MailSubject: subject,
      MailBody:    body,
      MailFrom:    rule.MailFrom ?? null,
      MailCC:      rule.MailCC   ?? null,
      MailBCC:     rule.MailBCC  ?? null,
      ToEmail:     inv.CustomerEmail,
      ToName:      tokenData.CustomerName,
    };
  }

  /**
   * Send a one-off manual reminder email for a specific invoice and log it.
   * Body/subject are already token-replaced by the preview step.
   * @param orgUID - Organisation UID (scope guard)
   * @param dto - Payload from the front-end (edited content after preview)
   * @param userUID - Actor who triggered the send
   */
  async sendManual(orgUID: number, dto: SendManualReminderDto, userUID: number): Promise<void> {
    const valid = await this.repo.transOrgCheck(orgUID, dto.TransUID);
    if (!valid) throw new NotFoundException("Invoice not found");

    /* Body is already token-replaced — buildReminderEmail just wraps it in the email layout */
    const { html } = buildReminderEmail(dto.MailSubject, dto.MailBody, {} as ReminderTokenData);
    await this.mail.send(dto.ToEmail, dto.ToName, dto.MailSubject, html, {
      ...(dto.MailFrom ? { replyTo: dto.MailFrom } : {}),
      ...(dto.MailCC   ? { cc:  dto.MailCC  }       : {}),
      ...(dto.MailBCC  ? { bcc: dto.MailBCC }        : {}),
    });

    await this.repo.logSend({
      OrgUID:          orgUID,
      ReminderRuleUID: dto.ReminderRuleUID,
      TransUID:        dto.TransUID,
      SentType:        "Manual",
      SentByUserUID:   userUID,
      CustomerUID:     dto.CustomerUID ?? 0,
      CustomerName:    dto.ToName,
      ToEmail:         dto.ToEmail,
      MailSubject:     dto.MailSubject || null,
      MailBody:        dto.MailBody    || null,
    });

    this.logger.log(`Manual reminder sent: inv ${dto.TransUID} → ${dto.ToEmail} by user ${userUID}`);
  }

  /* ── Queue-based trigger (called by POST /api/reminders/automatic/fire) ── */

  /**
   * Fetches all matching invoices across all orgs and dispatches one reminder per invoice.
   * @returns void
   */
  async queueAllReminders(): Promise<void> {
    const today   = this.todayStr();
    const orgUIDs = await this.repo.activeOrgUIDs();
    this.logger.log(`Reminders: queueing for ${orgUIDs.length} org(s) on ${today}`);

    for (const orgUID of orgUIDs) {
      const [rules, orgName, admin] = await Promise.all([
        this.repo.enabledRules(orgUID),
        this.repo.orgName(orgUID),
        this.repo.orgSuperAdminEmail(orgUID),
      ]);

      for (const rule of rules) {
        if (rule.Type !== "Automatic") continue;
        if (!rule.MailSubject || !rule.MailBody) {
          this.logger.warn(`Reminder rule ${rule.ReminderRuleUID} skipped — no email template`);
          continue;
        }

        const invoices = await this.repo.matchingInvoices(orgUID, rule.DayOffset, today);
        const jobs: { name: string; data: ReminderJobData; opts: object }[] = [];

        for (const inv of invoices) {
          if (!inv.CustomerEmail) continue;
          if (await this.repo.alreadySent(rule.ReminderRuleUID, inv.TransUID, today)) continue;

          const tokenData: ReminderTokenData = {
            CustomerName: String(inv.CustomerName ?? "Customer"),
            InvoiceNo:    inv.UniqueNumber,
            InvoiceDate:  this.formatDate(inv.TransDate),
            DueDate:      this.formatDate(inv.DueDate),
            DueAmount:    this.formatAmount(Number(inv.BalanceAmount)),
            CompanyName:  orgName || "Your Company",
          };

          const { subject, html } = buildReminderEmail(rule.MailSubject, rule.MailBody, tokenData);
          const replyTo = rule.MailFrom || (admin ? admin.email : null);

          jobs.push({
            name: "send-reminder",
            data: {
              orgUID,
              ruleUID:       rule.ReminderRuleUID,
              transUID:      inv.TransUID,
              customerUID:   Number(inv.CustomerUID),
              customerEmail: inv.CustomerEmail,
              customerName:  tokenData.CustomerName,
              subject,
              html,
              replyTo:  replyTo  ?? null,
              cc:  rule.MailCC  ?? null,
              bcc: rule.MailBCC ?? null,
            },
            opts: { attempts: 3, backoff: { type: "exponential", delay: 5000 } },
          });
        }

        if (jobs.length > 0) {
          await this.dispatch(jobs);
          this.logger.log(`Dispatched ${jobs.length} reminders for rule ${rule.ReminderRuleUID}`);
        }
      }
    }

    await this.repo.pruneLog(this.daysAgo(90));
  }

  /**
   * A long-running server queues the jobs for RemindersWorker. Vercel has no process that stays alive to work
   * the queue, so there the emails are sent here, a few at a time, with the same three attempts.
   * @param jobs - Reminder jobs of one rule
   * @returns void
   */
  private async dispatch(jobs: { name: string; data: ReminderJobData; opts: object }[]): Promise<void> {
    if (!process.env.VERCEL) {
      await this.queue.addBulk(jobs);
      return;
    }

    const BATCH = 5;
    for (let i = 0; i < jobs.length; i += BATCH) {
      await Promise.all(jobs.slice(i, i + BATCH).map((job) => this.sendWithRetry(job.data)));
    }
  }

  /**
   * @param data - Reminder to send
   * @returns void, a reminder that still fails is logged and does not stop the others
   */
  private async sendWithRetry(data: ReminderJobData): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.processSingleReminder(data);
        return;
      } catch (err) {
        this.logger.error(`Reminder for trans ${data.transUID} failed (attempt ${attempt}): ${(err as Error).message}`);
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
    }
  }

  /**
   * Sends one reminder email and logs it. Called per job by RemindersWorker, or by dispatch() on Vercel.
   * @param data - ReminderJobData from the BullMQ job
   * @returns void
   */
  async processSingleReminder(data: ReminderJobData): Promise<void> {
    const today = this.todayStr();

    // Guard against duplicate sends on job retry
    if (await this.repo.alreadySent(data.ruleUID, data.transUID, today)) return;

    await this.mail.send(data.customerEmail, data.customerName, data.subject, data.html, {
      ...(data.replyTo ? { replyTo: data.replyTo } : {}),
      ...(data.cc      ? { cc:  data.cc  }         : {}),
      ...(data.bcc     ? { bcc: data.bcc }          : {}),
    });

    this.logger.log(`Email sent: rule ${data.ruleUID}, trans ${data.transUID} → ${data.customerEmail}`);

    try {
      await this.repo.logSend({
        OrgUID:          data.orgUID,
        ReminderRuleUID: data.ruleUID,
        TransUID:        data.transUID,
        SentType:        "Automatic",
        SentByUserUID:   null,
        CustomerUID:     data.customerUID,
        CustomerName:    data.customerName,
        ToEmail:         data.customerEmail,
        MailSubject:     data.subject,
        MailBody:        data.html,
      });
      this.logger.log(`Log inserted: rule ${data.ruleUID}, trans ${data.transUID}`);
    } catch (logErr) {
      this.logger.error(`logSend failed for trans ${data.transUID}: ${(logErr as Error).message}`);
    }
  }

  /**
   * @param d - Date from DB (may be Date object or string)
   * @returns Formatted date string e.g. "15 Jan 2025"
   */
  private formatDate(d: Date | string | null | undefined): string {
    if (!d) return "";
    const date = new Date(d);
    return isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  }

  /**
   * @param amount - Numeric balance amount
   * @returns Formatted amount string e.g. "1,00,000.00"
   */
  private formatAmount(amount: number): string {
    return new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  }

  /** @returns Today's date as YYYY-MM-DD */
  private todayStr(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * @param n - Number of days ago
   * @returns Date string YYYY-MM-DD
   */
  private daysAgo(n: number): string {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toISOString().slice(0, 10);
  }
}
