/* ─────────────────────────────────────────────────────────────────────────────
   Communication Log — Workflow Engine columns
   Goal: extend Security.CommunicationLogTbl to record every action fired by
         the Workflow Engine (email, webhook, app notification, WhatsApp, SMS)
         alongside existing Manual / Automatic / Send rows.

   All ADD COLUMN IF NOT EXISTS → safe to re-run on existing installs.
   Run once; verify with the query at the bottom before marking done.
   ───────────────────────────────────────────────────────────────────────────── */

ALTER TABLE Security.CommunicationLogTbl

  /* Which workflow rule fired this action */
  ADD COLUMN IF NOT EXISTS WorkflowRuleUID  INT          NULL
    COMMENT 'FK → Settings.WorkflowRulesTbl. NULL for non-workflow rows.'
  AFTER ReminderRuleUID,

  /* Which specific action row within that rule */
  ADD COLUMN IF NOT EXISTS ActionUID        INT          NULL
    COMMENT 'FK → Settings.WorkflowActionsTbl. NULL for non-workflow rows.'
  AFTER WorkflowRuleUID,

  /* Module that produced the transaction (invoice | purchase | sales-return …) */
  ADD COLUMN IF NOT EXISTS ModuleName       VARCHAR(50)  NULL
    COMMENT 'Module key e.g. invoice, purchase. NULL for non-workflow rows.'
  AFTER EntityType,

  /* Event that matched the rule (created | cancelled | payment_received …) */
  ADD COLUMN IF NOT EXISTS TriggerEvent     VARCHAR(50)  NULL
    COMMENT 'Trigger key e.g. created, cancelled. NULL for non-workflow rows.'
  AFTER ModuleName,

  /* Error detail when Status = Failed */
  ADD COLUMN IF NOT EXISTS ErrorMessage     TEXT         NULL
    COMMENT 'Populated only when Status = Failed.'
  AFTER Status,

  /* Supporting indexes for the workflow history view */
  ADD INDEX IF NOT EXISTS idx_comm_wfr   (WorkflowRuleUID, EntityUID),
  ADD INDEX IF NOT EXISTS idx_comm_module (OrgUID, ModuleName, TriggerEvent, SentOn);

/* ── Verify after running ───────────────────────────────────────────────────
   SELECT COUNT(*) AS WorkflowRows
   FROM   Security.CommunicationLogTbl
   WHERE  SentType = 'Workflow';
   -- Should be 0 (no data yet) or match your test sends.
─────────────────────────────────────────────────────────────────────────── */
