import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../../core/database/database.service";
import { WriteContext } from "../../core/request/write-context";
import { CiValidationError } from "../../core/response/ci-response";
import { WorkflowRulesRepository } from "./workflow-rules.repository";

@Injectable()
export class WorkflowRulesService {
  constructor(
    private readonly repo: WorkflowRulesRepository,
    private readonly db: DatabaseService
  ) {}

  async getList(orgUID: number): Promise<{ Rules: any[]; TotalCount: number }> {
    const rules = await this.repo.list(orgUID);
    return { Rules: rules, TotalCount: rules.length };
  }

  async getOne(orgUID: number, uid: number): Promise<{ Rule: any }> {
    const rule = await this.repo.findRule(orgUID, uid);
    if (!rule) throw new CiValidationError("Workflow rule not found.");

    const conditions = await this.repo.findConditions(uid);
    const actions    = await this.repo.findActions(uid);

    /* re-pack typed columns → ActionConfig object for the frontend */
    for (const a of actions) {
      const cfg: Record<string, any> = {};
      if (a.ActionType === "email") {
        cfg.subject    = a.EmailSubject    ?? "";
        cfg.body       = a.EmailBody       ?? "";
        cfg.bodyStyle  = a.EmailBodyStyle  ?? "Plain";
        cfg.themeColor = a.EmailThemeColor ?? "navy";
        cfg.recipients = typeof a.EmailRecipients === "string"
          ? JSON.parse(a.EmailRecipients)
          : (a.EmailRecipients ?? []);
      } else if (a.ActionType === "notification") {
        cfg.title   = a.NotifTitle   ?? "";
        cfg.message = a.NotifMessage ?? "";
      } else if (a.ActionType === "webhook") {
        cfg.url    = a.WebhookUrl    ?? "";
        cfg.method = a.WebhookMethod ?? "POST";
      }
      a.ActionConfig = cfg;
      /* strip raw columns — frontend only needs ActionConfig */
      for (const col of ["EmailSubject","EmailBody","EmailBodyStyle","EmailThemeColor","EmailRecipients",
                          "NotifTitle","NotifMessage","WebhookUrl","WebhookMethod"]) {
        delete a[col];
      }
    }

    return { Rule: { ...rule, Conditions: conditions, Actions: actions } };
  }

  async save(payload: Record<string, any>, ctx: WriteContext): Promise<void> {
    const uid      = Number(payload.WorkflowRuleUID) || 0;
    const isUpdate = uid > 0;

    if (isUpdate) {
      const existing = await this.repo.findRule(ctx.orgUID, uid);
      if (!existing) throw new CiValidationError("Workflow rule not found.");
    }

    const ruleName     = String(payload.RuleName || "").trim().slice(0, 100);
    const moduleName   = String(payload.ModuleName || "").trim();
    const triggerEvent = String(payload.TriggerEvent || "").trim();

    if (!ruleName)     throw new CiValidationError("Rule name is required.");
    if (!moduleName)   throw new CiValidationError("Module is required.");
    if (!triggerEvent) throw new CiValidationError("Trigger event is required.");

    const conditionLogic = payload.ConditionLogic === "OR" ? "OR" : "AND";

    const ruleData: Record<string, any> = {
      OrgUID:         ctx.orgUID,
      RuleName:       ruleName,
      Description:    payload.Description ? String(payload.Description).trim().slice(0, 500) : null,
      ModuleName:     moduleName,
      TriggerEvent:   triggerEvent,
      ConditionLogic: conditionLogic,
      UpdatedBy:      ctx.userUID,
    };

    const rawConditions: any[] = Array.isArray(payload.Conditions) ? payload.Conditions : [];
    const rawActions:    any[] = Array.isArray(payload.Actions)    ? payload.Actions    : [];

    if (!rawActions.length) throw new CiValidationError("At least one action is required.");

    /* Track per-group SortOrder so conditions within a group are ordered correctly */
    const groupCounters = new Map<number, number>();
    const conditionRows = rawConditions.map((c: any) => {
      const groupUID   = Number(c.GroupUID) > 0 ? Number(c.GroupUID) : 1;
      const groupLogic = c.GroupLogic === "OR" ? "OR" : "AND";
      const sortOrder  = groupCounters.get(groupUID) ?? 0;
      groupCounters.set(groupUID, sortOrder + 1);
      return {
        FieldName:  String(c.FieldName  || ""),
        Operator:   String(c.Operator   || ""),
        FieldValue: String(c.FieldValue || ""),
        SortOrder:  sortOrder,
        GroupUID:   groupUID,
        GroupLogic: groupLogic,
      };
    });

    const validColors = new Set(["navy", "green", "purple", "crimson", "slate"]);

    const actionRows = rawActions.map((a: any, i: number) => {
      const type = String(a.ActionType || "");
      const cfg  = (a.ActionConfig && typeof a.ActionConfig === "object") ? a.ActionConfig : {};
      const row: Record<string, any> = { ActionType: type, SortOrder: i };

      if (type === "email") {
        row.EmailSubject    = String(cfg.subject   || "").trim().slice(0, 500)  || null;
        row.EmailBody       = cfg.body             || null;
        row.EmailBodyStyle  = cfg.bodyStyle === "Themed" ? "Themed" : "Plain";
        row.EmailThemeColor = validColors.has(cfg.themeColor) ? cfg.themeColor : "navy";
        row.EmailRecipients = Array.isArray(cfg.recipients) && cfg.recipients.length
          ? JSON.stringify(cfg.recipients) : null;
      } else if (type === "notification") {
        row.NotifTitle   = String(cfg.title   || "").trim().slice(0, 255) || null;
        row.NotifMessage = String(cfg.message || "").trim().slice(0, 500) || null;
      } else if (type === "webhook") {
        row.WebhookUrl    = String(cfg.url || "").trim().slice(0, 1000) || null;
        row.WebhookMethod = cfg.method === "GET" ? "GET" : "POST";
      }

      return row;
    });

    await this.db.write.transaction(async (trx) => {
      let ruleUID = uid;

      if (isUpdate) {
        await this.repo.updateRule(ctx.orgUID, uid, ruleData, trx);
        await this.repo.deleteConditions(uid, trx);
        await this.repo.deleteActions(uid, trx);
      } else {
        ruleData.CreatedBy = ctx.userUID;
        ruleUID = await this.repo.insertRule(ruleData, trx);
      }

      const condRows = conditionRows.map((c) => ({ ...c, WorkflowRuleUID: ruleUID }));
      const actRows  = actionRows.map((a)  => ({ ...a, WorkflowRuleUID: ruleUID }));

      await this.repo.insertConditions(condRows, trx);
      await this.repo.insertActions(actRows, trx);
    });
  }

  async delete(uid: number, ctx: WriteContext): Promise<void> {
    const rule = await this.repo.findRule(ctx.orgUID, uid);
    if (!rule) throw new CiValidationError("Workflow rule not found.");
    if (rule.IsSystem) throw new CiValidationError("System rules cannot be deleted.");

    await this.db.write.transaction(async (trx) => {
      await this.repo.softDelete(ctx.orgUID, uid, ctx.userUID, trx);
    });
  }

  async toggle(uid: number, isActive: number, ctx: WriteContext): Promise<void> {
    const rule = await this.repo.findRule(ctx.orgUID, uid);
    if (!rule) throw new CiValidationError("Workflow rule not found.");

    await this.db.write.transaction(async (trx) => {
      await this.repo.toggle(ctx.orgUID, uid, isActive ? 1 : 0, ctx.userUID, trx);
    });
  }
}
