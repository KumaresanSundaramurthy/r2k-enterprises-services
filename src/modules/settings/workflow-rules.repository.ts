import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

const WFR = "Settings.WorkflowRulesTbl";
const WFC = "Settings.WorkflowConditionsTbl";
const WFA = "Settings.WorkflowActionsTbl";

type Row = Record<string, any>;

@Injectable()
export class WorkflowRulesRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  async list(orgUID: number): Promise<Row[]> {
    return this.read(`${WFR} as wfr`)
      .select(
        "wfr.WorkflowRuleUID",
        "wfr.RuleName",
        "wfr.Description",
        "wfr.ModuleName",
        "wfr.TriggerEvent",
        "wfr.ConditionLogic",
        "wfr.ExecutionOrder",
        "wfr.IsActive",
        "wfr.IsSystem",
        "wfr.CreatedOn",
        "wfr.UpdatedOn",
        this.read.raw("(SELECT COUNT(*) FROM Settings.WorkflowConditionsTbl WHERE WorkflowRuleUID = wfr.WorkflowRuleUID) AS ConditionCount"),
        this.read.raw("(SELECT GROUP_CONCAT(ActionType ORDER BY SortOrder SEPARATOR ',') FROM Settings.WorkflowActionsTbl WHERE WorkflowRuleUID = wfr.WorkflowRuleUID) AS ActionTypes")
      )
      .where({ "wfr.OrgUID": orgUID, "wfr.IsDeleted": 0 })
      .orderBy("wfr.ExecutionOrder", "asc")
      .orderBy("wfr.WorkflowRuleUID", "asc");
  }

  async findRule(orgUID: number, uid: number): Promise<Row | null> {
    const row = await this.read(WFR)
      .select("WorkflowRuleUID", "RuleName", "Description", "ModuleName", "TriggerEvent", "ConditionLogic", "IsActive", "IsSystem")
      .where({ WorkflowRuleUID: uid, OrgUID: orgUID, IsDeleted: 0 })
      .first();
    return row ?? null;
  }

  async findActiveRulesForTrigger(orgUID: number, moduleName: string, triggerEvent: string): Promise<Row[]> {
    return this.read(WFR)
      .select("WorkflowRuleUID", "RuleName", "ConditionLogic")
      .where({ OrgUID: orgUID, ModuleName: moduleName, TriggerEvent: triggerEvent, IsActive: 1, IsDeleted: 0 })
      .orderBy("ExecutionOrder", "asc")
      .orderBy("WorkflowRuleUID", "asc");
  }

  async findConditions(ruleUID: number): Promise<Row[]> {
    return this.read(WFC)
      .select("ConditionUID", "FieldName", "Operator", "FieldValue", "SortOrder", "GroupUID", "GroupLogic")
      .where({ WorkflowRuleUID: ruleUID })
      .orderBy("GroupUID", "asc")
      .orderBy("SortOrder", "asc");
  }

  async findActions(ruleUID: number): Promise<Row[]> {
    return this.read(WFA)
      .select(
        "ActionUID", "ActionType", "SortOrder",
        "EmailSubject", "EmailBody", "EmailBodyStyle", "EmailThemeColor", "EmailRecipients",
        "NotifTitle", "NotifMessage",
        "WebhookUrl", "WebhookMethod"
      )
      .where({ WorkflowRuleUID: ruleUID })
      .orderBy("SortOrder", "asc");
  }

  async insertRule(data: Row, trx: Knex.Transaction): Promise<number> {
    const [id] = await trx(WFR).insert(data);
    return Number(id);
  }

  async updateRule(orgUID: number, uid: number, data: Row, trx: Knex.Transaction): Promise<void> {
    await trx(WFR).where({ WorkflowRuleUID: uid, OrgUID: orgUID }).update(data);
  }

  async insertConditions(conditions: Row[], trx: Knex.Transaction): Promise<void> {
    if (conditions.length) await trx(WFC).insert(conditions);
  }

  async deleteConditions(ruleUID: number, trx: Knex.Transaction): Promise<void> {
    await trx(WFC).where({ WorkflowRuleUID: ruleUID }).delete();
  }

  async insertActions(actions: Row[], trx: Knex.Transaction): Promise<void> {
    if (actions.length) await trx(WFA).insert(actions);
  }

  async deleteActions(ruleUID: number, trx: Knex.Transaction): Promise<void> {
    await trx(WFA).where({ WorkflowRuleUID: ruleUID }).delete();
  }

  async softDelete(orgUID: number, uid: number, updatedBy: number, trx: Knex.Transaction): Promise<void> {
    await trx(WFR).where({ WorkflowRuleUID: uid, OrgUID: orgUID }).update({ IsDeleted: 1, UpdatedBy: updatedBy });
  }

  async toggle(orgUID: number, uid: number, isActive: number, updatedBy: number, trx: Knex.Transaction): Promise<void> {
    await trx(WFR).where({ WorkflowRuleUID: uid, OrgUID: orgUID, IsDeleted: 0 }).update({ IsActive: isActive, UpdatedBy: updatedBy });
  }
}
