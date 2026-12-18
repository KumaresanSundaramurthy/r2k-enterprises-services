import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { MailService } from "../../common/mail/mail.service";
import { buildReminderEmail, renderTemplate, ReminderTokenData } from "./reminder-email";
import { RemindersRepository, ReminderRule, InvoiceForPreview } from "./reminders.repository";
import { SendManualReminderDto } from "./dto/reminder.dto";

@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);

  constructor(
    private readonly repo: RemindersRepository,
    private readonly mail: MailService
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
      ToEmail:         dto.ToEmail,
      MailSubject:     dto.MailSubject || null,
      FiredDate:       this.todayStr(),
    });

    this.logger.log(`Manual reminder sent: inv ${dto.TransUID} → ${dto.ToEmail} by user ${userUID}`);
  }

  /* ── Cron / trigger entry point ── */

  /**
   * Fire reminder emails for all orgs with enabled rules.
   * Called by the internal cron (RemindersCron) and the external POST /api/reminders/fire endpoint.
   */
  async fireAllReminders(): Promise<void> {
    const today   = this.todayStr();
    const orgUIDs = await this.repo.activeOrgUIDs();
    this.logger.log(`Reminders: checking ${orgUIDs.length} org(s) for ${today}`);

    for (const orgUID of orgUIDs) {
      await this.fireForOrg(orgUID, today);
    }

    // Keep log table clean — purge entries older than 90 days
    await this.repo.pruneLog(this.daysAgo(90));
  }

  /**
   * @param orgUID - Organisation UID
   * @param today - YYYY-MM-DD
   */
  private async fireForOrg(orgUID: number, today: string): Promise<void> {
    const [rules, orgName, admin] = await Promise.all([
      this.repo.enabledRules(orgUID),
      this.repo.orgName(orgUID),
      this.repo.orgSuperAdminEmail(orgUID),
    ]);

    for (const rule of rules) {
      if (rule.Type !== "Automatic") continue;
      if (!rule.MailSubject || !rule.MailBody) {
        this.logger.warn(`Reminder ${rule.ReminderRuleUID} skipped — no email template configured`);
        continue;
      }

      const invoices = await this.repo.matchingInvoices(orgUID, rule.DayOffset, today);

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

        try {
          const { subject, html } = buildReminderEmail(rule.MailSubject, rule.MailBody, tokenData);
          const replyTo = rule.MailFrom || (admin ? admin.email : undefined);
          await this.mail.send(
            inv.CustomerEmail,
            tokenData.CustomerName,
            subject,
            html,
            {
              ...(replyTo           ? { replyTo }             : {}),
              ...(rule.MailCC       ? { cc:  rule.MailCC  }   : {}),
              ...(rule.MailBCC      ? { bcc: rule.MailBCC }   : {}),
            }
          );
          await this.repo.logSend({
            OrgUID:          orgUID,
            ReminderRuleUID: rule.ReminderRuleUID,
            TransUID:        inv.TransUID,
            SentType:        "Automatic",
            SentByUserUID:   null,
            ToEmail:         inv.CustomerEmail,
            MailSubject:     subject,
            FiredDate:       today,
          });
          this.logger.log(`Reminder sent: rule ${rule.ReminderRuleUID}, inv ${inv.UniqueNumber} → ${inv.CustomerEmail}`);
        } catch (err) {
          this.logger.error(`Reminder send failed: rule ${rule.ReminderRuleUID}, inv ${inv.UniqueNumber}`, err);
        }
      }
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
