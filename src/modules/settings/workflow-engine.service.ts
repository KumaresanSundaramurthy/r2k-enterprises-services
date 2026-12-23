import { Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { MailService } from "../../common/mail/mail.service";
import { DatabaseService } from "../../core/database/database.service";
import { WriteContext } from "../../core/request/write-context";
import { AuditLogService } from "../../libraries/audit-log/audit-log.service";
import { WorkflowRulesRepository } from "./workflow-rules.repository";
import { WorkflowJobData } from "./workflow-engine.worker";

const TRANS     = "Transaction.TransactionsTbl";
const CUSTOMERS = "Customers.CustomerTbl";
const ORGS      = "Organisation.OrganisationTbl";
const USERS     = "Users.UserTbl";
const COMM_LOG  = "Security.CommunicationLogTbl";

type Row = Record<string, any>;

/* Per-recipient result after resolving a recipient definition. */
interface ResolvedRecipient {
  email:         string;
  name:          string;
  recipientType: "Customer" | "User" | "Static";
  recipientUID:  number;
}

/* Workflow context passed to action executors for logging. */
interface WFRContext {
  orgUID:       number;
  ruleUID:      number;
  moduleName:   string;
  triggerEvent: string;
  transUID:     number;
}

const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");

@Injectable()
export class WorkflowEngineService {
  private readonly logger = new Logger(WorkflowEngineService.name);

  constructor(
    private readonly repo: WorkflowRulesRepository,
    private readonly db: DatabaseService,
    private readonly mail: MailService,
    private readonly audit: AuditLogService,
    @InjectQueue("workflow-rules") private readonly queue: Queue,
  ) {}

  /**
   * Push a workflow trigger job to BullMQ. Returns immediately — processing happens in the worker.
   * @param orgUID       - Organisation UID
   * @param moduleName   - Module key e.g. "invoice"
   * @param triggerEvent - Event key e.g. "created"
   * @param transData    - Transaction fields for condition evaluation and token replacement
   * @returns void
   */
  async enqueue(orgUID: number, moduleName: string, triggerEvent: string, transData: Record<string, any>): Promise<void> {
    await this.queue.add(
      "execute-workflow",
      { orgUID, moduleName, triggerEvent, transData } satisfies WorkflowJobData,
      { attempts: 3, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: 100, removeOnFail: 500 }
    );
  }

  /**
   * Load active rules for the trigger, evaluate conditions, execute and log matching actions.
   * Called by WorkflowEngineWorker for each job.
   * @param data - WorkflowJobData from the BullMQ job
   * @returns void
   */
  async processJob(data: WorkflowJobData): Promise<void> {
    const { orgUID, moduleName, triggerEvent, transData } = data;

    const rules = await this.repo.findActiveRulesForTrigger(orgUID, moduleName, triggerEvent);
    if (!rules.length) return;

    const enriched = await this.enrichTransData(orgUID, transData);
    const transUID = Number(enriched.TransUID ?? 0);

    for (const rule of rules) {
      try {
        const conditions = await this.repo.findConditions(rule.WorkflowRuleUID);
        if (!this.evaluateConditions(conditions, rule.ConditionLogic as string, enriched)) continue;

        const ctx: WFRContext = { orgUID, ruleUID: rule.WorkflowRuleUID, moduleName, triggerEvent, transUID };
        const actions   = await this.repo.findActions(rule.WorkflowRuleUID);
        let   executed  = 0;

        await Promise.all(
          actions.map(async (action) => {
            try {
              await this.executeAction(action, enriched, ctx);
              executed++;
            } catch (err) {
              this.logger.error(`Action ${action.ActionUID} in rule ${rule.WorkflowRuleUID} failed: ${(err as Error).message}`);
            }
          })
        );

        /* Audit log — one row per rule that matched, against the transaction */
        await this.logAudit(orgUID, rule, moduleName, triggerEvent, enriched, executed);
        this.logger.log(`Rule ${rule.WorkflowRuleUID} executed: ${executed}/${actions.length} action(s) for ${moduleName}.${triggerEvent} org=${orgUID}`);
      } catch (err) {
        this.logger.error(`Rule ${rule.WorkflowRuleUID} error: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Evaluate a rule's grouped condition set against the transaction data.
   * No conditions → rule always matches.
   * Each group is evaluated with its own GroupLogic (AND/OR within the group).
   * Groups are then combined with the rule-level logic (AND/OR between groups).
   * Backward compatible: conditions without GroupUID default to group 1, logic AND.
   * @param conditions - Array of condition rows from WorkflowConditionsTbl
   * @param logic      - Rule-level "AND" or "OR" applied between groups
   * @param data       - Enriched transaction data map
   * @returns true if the rule should fire
   */
  private evaluateConditions(conditions: Row[], logic: string, data: Record<string, any>): boolean {
    if (!conditions.length) return true;

    /* Bucket conditions by GroupUID (missing → group 1 for backward compat) */
    const groupMap = new Map<number, Row[]>();
    for (const c of conditions) {
      const gid = Number(c.GroupUID ?? 1);
      if (!groupMap.has(gid)) groupMap.set(gid, []);
      groupMap.get(gid)!.push(c);
    }

    /* Evaluate each group with its own GroupLogic */
    const groupResults = [...groupMap.values()].map((groupConds) => {
      const groupLogic = String(groupConds[0].GroupLogic ?? "AND");
      const results    = groupConds.map((c) => this.evaluateSingle(c, data));
      return groupLogic === "OR" ? results.some(Boolean) : results.every(Boolean);
    });

    /* Combine group results with the rule-level logic */
    return logic === "OR" ? groupResults.some(Boolean) : groupResults.every(Boolean);
  }

  /**
   * Evaluate one condition row against a data value.
   * @param cond - Condition row {FieldName, Operator, FieldValue}
   * @param data - Transaction data map
   * @returns boolean result of the comparison
   */
  private evaluateSingle(cond: Row, data: Record<string, any>): boolean {
    const actual = data[cond.FieldName];
    const target = String(cond.FieldValue ?? "");
    switch (cond.Operator) {
      case "equals":       return String(actual ?? "").toLowerCase() === target.toLowerCase();
      case "not_equals":   return String(actual ?? "").toLowerCase() !== target.toLowerCase();
      case "contains":     return String(actual ?? "").toLowerCase().includes(target.toLowerCase());
      case "greater_than": return Number(actual) > Number(target);
      case "less_than":    return Number(actual) < Number(target);
      case "is_empty":     return !actual || String(actual).trim() === "";
      case "is_not_empty": return !!actual && String(actual).trim() !== "";
      default:             return true;
    }
  }

  /**
   * Dispatch to the correct action executor based on ActionType.
   * @param action - Action row from WorkflowActionsTbl
   * @param data   - Enriched transaction data map
   * @param ctx    - Workflow context for logging
   * @returns void
   */
  private async executeAction(action: Row, data: Record<string, any>, ctx: WFRContext): Promise<void> {
    switch (action.ActionType) {
      case "email":        return this.executeEmailAction(action, data, ctx);
      case "webhook":      return this.executeWebhookAction(action, data, ctx);
      case "notification": this.logger.warn(`Notification actions not yet wired (ActionUID ${action.ActionUID})`); return;
      default:             this.logger.warn(`Unknown action type: ${action.ActionType}`); return;
    }
  }

  /**
   * Resolve recipients, replace tokens, build HTML, send email, and log each send attempt.
   * @param action - Action row with EmailSubject, EmailBody, EmailBodyStyle, EmailThemeColor, EmailRecipients
   * @param data   - Enriched transaction data map
   * @param ctx    - Workflow context for logging
   * @returns void
   */
  private async executeEmailAction(action: Row, data: Record<string, any>, ctx: WFRContext): Promise<void> {
    const rawRecipients: Row[] = typeof action.EmailRecipients === "string"
      ? JSON.parse(action.EmailRecipients)
      : (action.EmailRecipients ?? []);

    if (!rawRecipients.length) {
      this.logger.warn(`Email action ${action.ActionUID} skipped — no recipients defined`);
      return;
    }

    const subject = this.replaceTokens(action.EmailSubject ?? "", data);
    const body    = this.replaceTokens(action.EmailBody    ?? "", data);
    const orgName = String(data.OrgName ?? "");

    const html = action.EmailBodyStyle === "Themed"
      ? this.buildThemedEmail(body, String(action.EmailThemeColor ?? "navy"), orgName)
      : this.buildPlainEmail(body);

    const resolved = await this.resolveRecipients(rawRecipients, data);
    if (!resolved.length) {
      this.logger.warn(`Email action ${action.ActionUID} skipped — no valid resolved recipients`);
      return;
    }

    /* Send + log per recipient so a single failure does not block others */
    for (const recipient of resolved) {
      let sendError: string | undefined;
      try {
        await this.mail.send(recipient.email, recipient.name, subject, html);
      } catch (err) {
        sendError = (err as Error).message;
        this.logger.error(`Email to ${recipient.email} failed (Action ${action.ActionUID}): ${sendError}`);
      }

      await this.logComm({
        orgUID:           ctx.orgUID,
        ruleUID:          ctx.ruleUID,
        actionUID:        action.ActionUID,
        commType:         "Email",
        provider:         "brevo_smtp",
        moduleName:       ctx.moduleName,
        triggerEvent:     ctx.triggerEvent,
        transUID:         ctx.transUID,
        recipientType:    recipient.recipientType,
        recipientUID:     recipient.recipientUID,
        recipientName:    recipient.name,
        recipientContact: recipient.email,
        subject,
        status:           sendError ? "Failed" : "Sent",
        errorMessage:     sendError,
      });

      if (sendError) throw new Error(sendError); // let caller mark action as failed
    }
  }

  /**
   * Perform an HTTP call to the configured webhook URL, log the result.
   * @param action - Action row with WebhookUrl and WebhookMethod
   * @param data   - Enriched transaction data map
   * @param ctx    - Workflow context for logging
   * @returns void
   */
  private async executeWebhookAction(action: Row, data: Record<string, any>, ctx: WFRContext): Promise<void> {
    const url    = String(action.WebhookUrl ?? "").trim();
    const method = action.WebhookMethod === "GET" ? "GET" : "POST";
    if (!url) return;

    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), 10000);

    let webhookError: string | undefined;
    let statusCode   = 0;
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify({ orgUID: ctx.orgUID, ...data }) : undefined,
        signal: controller.signal,
      });
      statusCode = res.status;
      if (!res.ok) webhookError = `HTTP ${res.status}`;
      this.logger.log(`Webhook ${method} ${url} → ${res.status}`);
    } catch (err) {
      webhookError = (err as Error).message;
      this.logger.error(`Webhook ${url} failed (Action ${action.ActionUID}): ${webhookError}`);
    } finally {
      clearTimeout(timer);
    }

    await this.logComm({
      orgUID:           ctx.orgUID,
      ruleUID:          ctx.ruleUID,
      actionUID:        action.ActionUID,
      commType:         "Webhook",
      provider:         url.slice(0, 100),
      moduleName:       ctx.moduleName,
      triggerEvent:     ctx.triggerEvent,
      transUID:         ctx.transUID,
      recipientType:    "Static",
      recipientUID:     0,
      recipientName:    "",
      recipientContact: url.slice(0, 255),
      subject:          `${method} ${url}`.slice(0, 500),
      status:           webhookError ? "Failed" : "Sent",
      errorMessage:     webhookError ?? (statusCode ? `HTTP ${statusCode}` : undefined),
    });

    if (webhookError) throw new Error(webhookError);
  }

  /**
   * Resolve recipient definitions into typed {email, name, recipientType, recipientUID} tuples.
   * Fetches user emails from DB for user-type recipients.
   * @param recipients - Array of recipient objects {type, uid?, address?, name?}
   * @param data       - Enriched transaction data
   * @returns Array of resolved recipients with valid email addresses
   */
  private async resolveRecipients(recipients: Row[], data: Record<string, any>): Promise<ResolvedRecipient[]> {
    const result: ResolvedRecipient[] = [];

    for (const r of recipients) {
      if (r.type === "transaction_customer" && data.CustomerEmail) {
        result.push({
          email:         data.CustomerEmail,
          name:          String(data.CustomerName ?? ""),
          recipientType: "Customer",
          recipientUID:  Number(data.CustomerUID ?? 0),
        });
      } else if (r.type === "user" && r.uid) {
        const user = await this.db.read(USERS)
          .select("FirstName", "LastName", "EmailAddress")
          .where({ UserUID: r.uid })
          .first<Row | undefined>();
        if (user?.EmailAddress) {
          result.push({
            email:         user.EmailAddress,
            name:          `${user.FirstName ?? ""} ${user.LastName ?? ""}`.trim(),
            recipientType: "User",
            recipientUID:  Number(r.uid),
          });
        }
      } else if (r.type === "email" && r.address) {
        result.push({
          email:         r.address,
          name:          r.address,
          recipientType: "Static",
          recipientUID:  0,
        });
      }
    }

    return result.filter((r) => r.email);
  }

  /**
   * Fetch CustomerName, CustomerEmail, and OrgName from DB to enrich the transaction data.
   * @param orgUID    - Organisation UID
   * @param transData - Minimal transaction data passed from the caller
   * @returns Enriched data map with all original fields plus fetched values
   */
  private async enrichTransData(orgUID: number, transData: Record<string, any>): Promise<Record<string, any>> {
    const enriched: Record<string, any> = { ...transData };

    /* Map passed keys to template token names upfront */
    if (enriched.UniqueNumber !== undefined) enriched.InvoiceNo   = enriched.UniqueNumber;
    if (enriched.TransDate    !== undefined) enriched.InvoiceDate = enriched.TransDate;
    if (enriched.NetAmount    !== undefined) enriched.GrandTotal  = enriched.NetAmount;

    try {
      if (transData.TransUID) {
        const row = await this.db.read(`${TRANS} as t`)
          .select(
            "c.Name as CustomerName",
            "c.EmailAddress as CustomerEmail",
            "c.MobileNumber as CustomerMobile",
            "o.Name as OrgName",
            "o.EmailAddress as OrgEmail",
            "o.MobileNumber as OrgContact",
            "t.UniqueNumber as InvoiceNo",
            "t.TransDate as InvoiceDate",
            "t.SubTotal",
            "t.TaxAmount",
            "t.NetAmount as GrandTotal",
            this.db.read.raw("TRIM(CONCAT(COALESCE(u.FirstName, ''), ' ', COALESCE(u.LastName, ''))) AS SalesmanName"),
          )
          .leftJoin(`${CUSTOMERS} as c`, "c.CustomerUID", "t.PartyUID")
          .leftJoin(`${ORGS} as o`, "o.OrgUID", "t.OrgUID")
          .leftJoin(`${USERS} as u`, "u.UserUID", "t.CreatedBy")
          .where({ "t.TransUID": transData.TransUID, "t.OrgUID": orgUID })
          .first<Row | undefined>();

        if (row) {
          enriched.CustomerName   = row.CustomerName   ?? enriched.CustomerName  ?? "";
          enriched.CustomerEmail  = row.CustomerEmail  ?? enriched.CustomerEmail ?? "";
          enriched.CustomerMobile = row.CustomerMobile ?? "";
          enriched.OrgName        = row.OrgName        ?? enriched.OrgName       ?? "";
          enriched.OrgEmail       = row.OrgEmail       ?? "";
          enriched.OrgContact     = row.OrgContact     ?? "";
          enriched.InvoiceNo      = row.InvoiceNo      ?? enriched.InvoiceNo     ?? "";
          enriched.InvoiceDate    = row.InvoiceDate    ?? enriched.InvoiceDate   ?? "";
          enriched.SubTotal       = row.SubTotal       ?? "";
          enriched.TaxAmount      = row.TaxAmount      ?? "";
          enriched.GrandTotal     = row.GrandTotal     ?? enriched.GrandTotal    ?? "";
          enriched.SalesmanName   = row.SalesmanName   ?? "";
        }
      }
    } catch (err) {
      this.logger.error(`enrichTransData failed: ${(err as Error).message}`);
    }

    return enriched;
  }

  /**
   * Insert one row into Security.CommunicationLogTbl for a workflow action attempt.
   * Never throws — a log failure must not fail the action itself.
   * @param params - Communication log fields
   * @returns void
   */
  private async logComm(params: {
    orgUID:           number;
    ruleUID:          number;
    actionUID:        number;
    commType:         string;
    provider:         string;
    moduleName:       string;
    triggerEvent:     string;
    transUID:         number;
    recipientType:    string;
    recipientUID:     number;
    recipientName:    string;
    recipientContact: string;
    subject:          string;
    status:           "Sent" | "Failed";
    errorMessage?:    string;
  }): Promise<void> {
    try {
      await this.db.write(COMM_LOG).insert({
        OrgUID:           params.orgUID,
        CommType:         params.commType,
        Provider:         params.provider,
        RecipientType:    params.recipientType,
        RecipientUID:     params.recipientUID,
        RecipientName:    params.recipientName,
        SentType:         "Workflow",
        ReminderRuleUID:  null,
        WorkflowRuleUID:  params.ruleUID,
        ActionUID:        params.actionUID,
        EntityUID:        params.transUID,
        EntityType:       this.entityTypeOf(params.moduleName),
        ModuleUID:        null,
        ModuleName:       params.moduleName,
        TriggerEvent:     params.triggerEvent,
        RecipientContact: params.recipientContact,
        Subject:          params.subject ?? "",
        Message:          "",
        Status:           params.status,
        ProviderResponse: null,
        ErrorMessage:     params.errorMessage ?? null,
        SentBy:           0,
        SentOn:           nowUtc(),
      });
    } catch (err) {
      this.logger.error(`logComm failed: ${(err as Error).message}`);
    }
  }

  /**
   * Write one audit log row (against the transaction) for each matched rule execution.
   * Uses a system context (userUID=0) since the workflow runs asynchronously with no session.
   * Never throws — an audit failure must not fail the job.
   * @param orgUID      - Organisation UID
   * @param rule        - Rule row {WorkflowRuleUID, RuleName}
   * @param moduleName  - e.g. "invoice"
   * @param triggerEvent - e.g. "created"
   * @param data        - Enriched transaction data
   * @param executed    - Count of actions that completed successfully
   * @returns void
   */
  private async logAudit(
    orgUID:       number,
    rule:         Row,
    moduleName:   string,
    triggerEvent: string,
    data:         Record<string, any>,
    executed:     number
  ): Promise<void> {
    try {
      const systemCtx: WriteContext = { orgUID, userUID: 0, branchUID: null, ipAddress: "0.0.0.0", userAgent: "WorkflowEngine/1.0" };
      await this.audit.log(systemCtx, {
        action:      "WORKFLOW_FIRED",
        entityType:  this.entityTypeOf(moduleName),
        entityUID:   Number(data.TransUID ?? 0),
        entityRef:   String(data.UniqueNumber ?? ""),
        summary:     `Workflow rule '${rule.RuleName ?? rule.WorkflowRuleUID}' fired — ${executed} action(s) executed`,
        module:      "WorkflowEngine",
        category:    "TRANSACTION",
        result:      executed > 0 ? "SUCCESS" : "FAILED",
        details:     { WorkflowRuleUID: rule.WorkflowRuleUID, ModuleName: moduleName, TriggerEvent: triggerEvent, ActionsExecuted: executed },
      });
    } catch (err) {
      this.logger.error(`logAudit failed: ${(err as Error).message}`);
    }
  }

  /**
   * Replace {{TokenName}} placeholders in a template string with values from the data map.
   * Unrecognised tokens are left as-is so the email does not look broken.
   * @param template - Template string containing {{Token}} placeholders
   * @param data     - Map of token keys to replacement values
   * @returns Rendered string
   */
  private replaceTokens(template: string, data: Record<string, any>): string {
    if (!template) return "";
    return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
      data[key] !== undefined && data[key] !== null ? String(data[key]) : `{{${key}}}`
    );
  }

  /**
   * @param moduleName - Module key e.g. "invoice"
   * @returns Capitalised entity type string e.g. "Invoice"
   */
  private entityTypeOf(moduleName: string): string {
    return moduleName.charAt(0).toUpperCase() + moduleName.slice(1);
  }

  /**
   * Wrap body HTML in a minimal plain email shell.
   * @param body - Token-replaced HTML body from Quill
   * @returns Full HTML email string
   */
  private buildPlainEmail(body: string): string {
    return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:36px 16px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.07);">
      <tr><td style="padding:36px;font-size:14px;color:#374151;line-height:1.8;">${body}</td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
  }

  /**
   * Wrap body HTML in a branded themed email shell matching the selected theme color.
   * @param body       - Token-replaced HTML body from Quill
   * @param themeColor - One of navy | green | purple | crimson | slate
   * @param orgName    - Organisation name shown in the footer
   * @returns Full HTML email string
   */
  private buildThemedEmail(body: string, themeColor: string, orgName: string): string {
    const themes: Record<string, { g1: string; g2: string }> = {
      navy:    { g1: "#0a1628", g2: "#1a2d4f" },
      green:   { g1: "#064e3b", g2: "#065f46" },
      purple:  { g1: "#3b0764", g2: "#4c1d95" },
      crimson: { g1: "#7f1d1d", g2: "#991b1b" },
      slate:   { g1: "#1e293b", g2: "#334155" },
    };
    const t    = themes[themeColor] ?? themes.navy;
    const safe = orgName.replace(/</g, "&lt;").replace(/>/g, "&gt;");

    return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:36px 16px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.07);">
      <tr>
        <td style="background:linear-gradient(135deg,${t.g1},${t.g2});padding:28px 36px;">
          <div>
            <span style="font-size:18px;font-weight:800;color:#f59e0b;">RISHIKA 2K</span>
            <span style="font-size:18px;font-weight:300;color:#e2e8f0;"> ENTERPRISES</span>
          </div>
          <p style="margin:4px 0 0;font-size:11px;color:#94a3b8;letter-spacing:2px;text-transform:uppercase;">Automated Notification</p>
        </td>
      </tr>
      <tr>
        <td style="padding:36px;font-size:14px;color:#374151;line-height:1.8;">${body}</td>
      </tr>
      <tr>
        <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 36px;text-align:center;">
          <p style="margin:0;font-size:11px;color:#94a3b8;">This is an automated notification from ${safe}. Please do not reply to this email.</p>
        </td>
      </tr>
    </table>
  </td></tr>
</table>
</body></html>`;
  }
}
