-- Settings.ReminderRulesTbl — org-level automated reminder rules
-- Settings.ReminderLogTbl   — unified audit log (automated + manual sends)
-- Run once; all are idempotent.

CREATE TABLE IF NOT EXISTS Settings.ReminderRulesTbl (
  ReminderRuleUID  INT          NOT NULL AUTO_INCREMENT PRIMARY KEY,
  OrgUID           INT          NOT NULL,
  RuleName         VARCHAR(100) NOT NULL,
  TriggerType      VARCHAR(50)  NOT NULL DEFAULT 'invoice_due_date',
  DayOffset        INT          NOT NULL DEFAULT 0,
  IsEnabled        TINYINT(1)   NOT NULL DEFAULT 0,
  MailSubject      VARCHAR(500) NULL,
  MailBody         LONGTEXT     NULL,
  MailFrom         VARCHAR(255) NULL,
  MailCC           VARCHAR(500) NULL,
  MailBCC          VARCHAR(500) NULL,
  SortOrder        TINYINT      NOT NULL DEFAULT 0,
  CreatedBy        INT          NULL,
  UpdatedBy        INT          NULL,
  CreatedOn        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UpdatedOn        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_org_enabled (OrgUID, IsEnabled)
);

-- Run this ALTER if the table was created before MailSubject/MailBody were added:
-- ALTER TABLE Settings.ReminderRulesTbl
--   ADD COLUMN MailSubject VARCHAR(500) NULL AFTER IsEnabled,
--   ADD COLUMN MailBody    LONGTEXT     NULL AFTER MailSubject;

-- Run this ALTER to add From/CC/BCC columns:
-- ALTER TABLE Settings.ReminderRulesTbl
--   ADD COLUMN MailFrom VARCHAR(255) NULL AFTER MailBody,
--   ADD COLUMN MailCC   VARCHAR(500) NULL AFTER MailFrom,
--   ADD COLUMN MailBCC  VARCHAR(500) NULL AFTER MailCC;

/* Unified reminder log — one row per email sent, whether automatic (cron) or manual (user).
   - SentType='Automatic': cron-fired; SentByUserUID is NULL; dedup via alreadySent() query
   - SentType='Manual':    user-triggered from invoice page; SentByUserUID is set
   FiredDate is stored separately so daily count queries stay fast without DATE() on SentAt. */
CREATE TABLE IF NOT EXISTS Settings.ReminderLogTbl (
  LogUID          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  OrgUID          INT          NOT NULL,
  ReminderRuleUID INT          NOT NULL,
  TransUID        BIGINT       NOT NULL,
  SentType        VARCHAR(10)  NOT NULL,
  SentByUserUID   INT          NULL,
  ToEmail         VARCHAR(500) NOT NULL,
  MailSubject     VARCHAR(500) NULL,
  FiredDate       DATE         NOT NULL,
  SentAt          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_org_date (OrgUID, FiredDate),
  INDEX idx_dedup    (ReminderRuleUID, TransUID, FiredDate, SentType),
  INDEX idx_cleanup  (FiredDate)
);

-- Migration: run these once to remove the old split tables after creating ReminderLogTbl
-- DROP TABLE IF EXISTS Settings.ReminderSentLogTbl;
-- DROP TABLE IF EXISTS Settings.ReminderManualLogTbl;
