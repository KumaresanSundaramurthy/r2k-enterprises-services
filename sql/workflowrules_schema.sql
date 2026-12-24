-- ─────────────────────────────────────────────────────────────────────────────
-- Workflow Rules tables — Settings database
-- Run once; all statements are idempotent (CREATE TABLE IF NOT EXISTS).
--
-- Tables:
--   Settings.WorkflowRulesTbl      — rule definitions (one row per rule)
--   Settings.WorkflowConditionsTbl — conditions per rule (cascade-deleted)
--   Settings.WorkflowActionsTbl    — actions per rule   (cascade-deleted)
--   Settings.WorkflowLogsTbl       — execution audit log
-- ─────────────────────────────────────────────────────────────────────────────


-- ═══════════════════════════════════════════════════════════════════════════════
-- 1. WorkflowRulesTbl
--    One row per automation rule per org.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS Settings.WorkflowRulesTbl (
  WorkflowRuleUID  INT          NOT NULL AUTO_INCREMENT,
  OrgUID           INT          NOT NULL,
  RuleName         VARCHAR(100) NOT NULL,
  Description      VARCHAR(500) NULL,
  ModuleName       VARCHAR(50)  NOT NULL COMMENT 'invoice | purchase | sales-return | purchase-return | payments | receipts | delivery-challan | quotation',
  TriggerEvent     VARCHAR(50)  NOT NULL COMMENT 'created | cancelled | payment_received',
  ConditionLogic   ENUM('AND','OR') NOT NULL DEFAULT 'AND' COMMENT 'How multiple conditions are combined',
  ExecutionOrder   INT          NOT NULL DEFAULT 0 COMMENT 'Lower number fires first when multiple rules match',
  IsActive         TINYINT(1)   NOT NULL DEFAULT 1,
  IsSystem         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = built-in rule; cannot be deleted by users',
  IsDeleted        TINYINT(1)   NOT NULL DEFAULT 0,
  CreatedBy        INT          NOT NULL,
  UpdatedBy        INT          NOT NULL,
  CreatedOn        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UpdatedOn        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (WorkflowRuleUID),
  INDEX idx_wfr_org_active  (OrgUID, IsActive, IsDeleted),
  INDEX idx_wfr_org_module  (OrgUID, ModuleName, TriggerEvent, IsActive, IsDeleted)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ═══════════════════════════════════════════════════════════════════════════════
-- 2. WorkflowConditionsTbl
--    Zero or more conditions per rule. Cascade-deleted when rule is deleted.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS Settings.WorkflowConditionsTbl (
  ConditionUID     INT          NOT NULL AUTO_INCREMENT,
  WorkflowRuleUID  INT          NOT NULL,
  FieldName        VARCHAR(50)  NOT NULL COMMENT 'GrandTotal | SubTotal | TaxAmount | TotalItems | CustomerName | CustomerType | VendorName',
  Operator         VARCHAR(20)  NOT NULL COMMENT '= | != | > | >= | < | <= | contains',
  FieldValue       VARCHAR(255) NOT NULL,
  SortOrder        TINYINT      NOT NULL DEFAULT 0,

  PRIMARY KEY (ConditionUID),
  INDEX idx_wfc_rule (WorkflowRuleUID),
  CONSTRAINT fk_wfc_rule
    FOREIGN KEY (WorkflowRuleUID)
    REFERENCES Settings.WorkflowRulesTbl (WorkflowRuleUID)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ═══════════════════════════════════════════════════════════════════════════════
-- 3. WorkflowActionsTbl
--    One or more actions per rule. Cascade-deleted when rule is deleted.
--    ActionConfig stores type-specific JSON:
--      email        → { "to": "...", "subject": "..." }
--      notification → { "title": "...", "message": "..." }
--      webhook      → { "url": "...", "method": "POST" }
--      whatsapp     → { "to": "{{CustomerMobile}}", "template": "..." }
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS Settings.WorkflowActionsTbl (
  ActionUID        INT          NOT NULL AUTO_INCREMENT,
  WorkflowRuleUID  INT          NOT NULL,
  ActionType       ENUM('email','notification','webhook','whatsapp') NOT NULL,
  ActionConfig     JSON         NULL COMMENT 'Type-specific config — see table comment',
  SortOrder        TINYINT      NOT NULL DEFAULT 0,

  PRIMARY KEY (ActionUID),
  INDEX idx_wfa_rule (WorkflowRuleUID),
  CONSTRAINT fk_wfa_rule
    FOREIGN KEY (WorkflowRuleUID)
    REFERENCES Settings.WorkflowRulesTbl (WorkflowRuleUID)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ═══════════════════════════════════════════════════════════════════════════════
-- 4. WorkflowLogsTbl
--    One row per rule execution attempt (success, failed, or skipped).
--    TransactionUID is BIGINT to cover all transaction table PKs.
--    Logs older than 90 days can be purged via idx_wfl_cleanup.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS Settings.WorkflowLogsTbl (
  LogUID           BIGINT       NOT NULL AUTO_INCREMENT,
  WorkflowRuleUID  INT          NOT NULL,
  OrgUID           INT          NOT NULL,
  TransactionUID   BIGINT       NULL COMMENT 'UID of the transaction that triggered the rule',
  ModuleName       VARCHAR(50)  NOT NULL,
  TriggerEvent     VARCHAR(50)  NOT NULL,
  Status           ENUM('success','failed','skipped') NOT NULL,
  ErrorMessage     TEXT         NULL COMMENT 'Populated on failed status',
  ExecutedOn       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (LogUID),
  INDEX idx_wfl_org_date   (OrgUID, ExecutedOn),
  INDEX idx_wfl_rule       (WorkflowRuleUID),
  INDEX idx_wfl_cleanup    (ExecutedOn) COMMENT 'Used for 90-day log purge'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ═══════════════════════════════════════════════════════════════════════════════
-- Migration 1: add IsSystem column (run once on existing installs)
-- ═══════════════════════════════════════════════════════════════════════════════
ALTER TABLE Settings.WorkflowRulesTbl
  ADD COLUMN IF NOT EXISTS IsSystem TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = built-in rule; cannot be deleted by users'
  AFTER IsActive;


-- ═══════════════════════════════════════════════════════════════════════════════
-- Migration 2: replace ActionConfig JSON blob with typed columns
--   Run once on existing installs.
--   ADD COLUMN IF NOT EXISTS is idempotent — safe to re-run.
--   DROP COLUMN only after confirming the new columns are live.
-- ═══════════════════════════════════════════════════════════════════════════════

-- Step A: add the new typed columns
ALTER TABLE Settings.WorkflowActionsTbl
  ADD COLUMN IF NOT EXISTS EmailSubject    VARCHAR(500)           NULL
    COMMENT 'Email action — subject line'
  AFTER ActionType,

  ADD COLUMN IF NOT EXISTS EmailBody       LONGTEXT               NULL
    COMMENT 'Email action — HTML body (Quill output)'
  AFTER EmailSubject,

  ADD COLUMN IF NOT EXISTS EmailBodyStyle  ENUM('Plain','Themed') NOT NULL DEFAULT 'Plain'
    COMMENT 'Email action — plain text or branded themed wrapper'
  AFTER EmailBody,

  ADD COLUMN IF NOT EXISTS EmailThemeColor VARCHAR(20)            NOT NULL DEFAULT 'navy'
    COMMENT 'Email action — theme colour: navy | green | purple | crimson | slate'
  AFTER EmailBodyStyle,

  ADD COLUMN IF NOT EXISTS EmailRecipients JSON                   NULL
    COMMENT 'Email action — recipient list [{type, uid?, address?}]'
  AFTER EmailThemeColor,

  ADD COLUMN IF NOT EXISTS NotifTitle      VARCHAR(255)           NULL
    COMMENT 'Notification action — title'
  AFTER EmailRecipients,

  ADD COLUMN IF NOT EXISTS NotifMessage    VARCHAR(500)           NULL
    COMMENT 'Notification action — message body'
  AFTER NotifTitle,

  ADD COLUMN IF NOT EXISTS WebhookUrl      VARCHAR(1000)          NULL
    COMMENT 'Webhook action — endpoint URL'
  AFTER NotifMessage,

  ADD COLUMN IF NOT EXISTS WebhookMethod   ENUM('POST','GET')     NOT NULL DEFAULT 'POST'
    COMMENT 'Webhook action — HTTP method'
  AFTER WebhookUrl;

-- Step B: drop the old ActionConfig blob (run after Step A is confirmed live)
ALTER TABLE Settings.WorkflowActionsTbl
  DROP COLUMN IF EXISTS ActionConfig;


-- ═══════════════════════════════════════════════════════════════════════════════
-- Migration 3: Grouped conditions support
--
--   Adds two columns to WorkflowConditionsTbl:
--     GroupUID   — which group this condition belongs to (1-based)
--     GroupLogic — AND/OR logic applied between conditions within that group
--
--   WorkflowRulesTbl.ConditionLogic (unchanged) now means:
--     logic applied BETWEEN groups (AND = all groups pass, OR = any group passes)
--
--   Existing rows automatically get GroupUID = 1, GroupLogic = 'AND' via
--   the column defaults — zero data loss, fully backward compatible.
--
--   ADD COLUMN IF NOT EXISTS is idempotent — safe to re-run.
--   The ADD INDEX at the end is NOT idempotent — run it once only.
-- ═══════════════════════════════════════════════════════════════════════════════

-- Step A: add GroupUID and GroupLogic columns
ALTER TABLE Settings.WorkflowConditionsTbl
  ADD COLUMN IF NOT EXISTS GroupUID    TINYINT          NOT NULL DEFAULT 1
    COMMENT '1-based group number. Conditions sharing the same GroupUID are evaluated together.'
  AFTER SortOrder,

  ADD COLUMN IF NOT EXISTS GroupLogic  ENUM('AND','OR') NOT NULL DEFAULT 'AND'
    COMMENT 'Logic applied between conditions within this group (AND / OR)'
  AFTER GroupUID;

-- Step B: compound index for efficient per-group fetch during rule evaluation
--   NOTE: not idempotent — run once only (errors if index already exists)
ALTER TABLE Settings.WorkflowConditionsTbl
  ADD INDEX idx_wfc_rule_group (WorkflowRuleUID, GroupUID);


-- ── VERIFY — run after migration to confirm everything is live ────────────────

-- Confirm new columns on WorkflowConditionsTbl:
SELECT
  COLUMN_NAME,
  COLUMN_TYPE,
  COLUMN_DEFAULT,
  IS_NULLABLE,
  COLUMN_COMMENT
FROM   INFORMATION_SCHEMA.COLUMNS
WHERE  TABLE_SCHEMA = 'Settings'
  AND  TABLE_NAME   = 'WorkflowConditionsTbl'
ORDER  BY ORDINAL_POSITION;

-- Confirm indexes on WorkflowConditionsTbl:
SELECT INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
FROM   INFORMATION_SCHEMA.STATISTICS
WHERE  TABLE_SCHEMA = 'Settings'
  AND  TABLE_NAME   = 'WorkflowConditionsTbl'
ORDER  BY INDEX_NAME, SEQ_IN_INDEX;

-- Confirm existing rows defaulted correctly (should show GroupUID=1, GroupLogic='AND'):
SELECT
  ConditionUID,
  WorkflowRuleUID,
  FieldName,
  SortOrder,
  GroupUID,
  GroupLogic
FROM   Settings.WorkflowConditionsTbl
ORDER  BY WorkflowRuleUID, GroupUID, SortOrder
LIMIT  20;
