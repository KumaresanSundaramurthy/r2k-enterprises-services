/* ─────────────────────────────────────────────────────────────────────────────
   Communication Log Migration
   Goal: unify Security.CommunicationLogTbl (Send Email/SMS) and
         Settings.ReminderLogTbl (Manual/Automatic reminders) into one table.

   Run Steps 1-3 in order. Run Step 4 only after verifying the data is correct.
   ───────────────────────────────────────────────────────────────────────────── */

/* ── Step 1: Add reminder-specific columns to Security.CommunicationLogTbl ── */
ALTER TABLE Security.CommunicationLogTbl
  ADD COLUMN SentType        VARCHAR(20)  NOT NULL DEFAULT 'Send'  AFTER CommType,
  ADD COLUMN ReminderRuleUID INT          NULL,
  ADD COLUMN EntityUID       BIGINT       NULL,
  ADD COLUMN EntityType      VARCHAR(30)  NULL,
  ADD COLUMN ModuleUID       INT          NULL,
  ADD INDEX  idx_reminder    (ReminderRuleUID, EntityUID, SentType);

/* ── Step 2: Backfill SentType for all existing Send Communication rows ────── */
UPDATE Security.CommunicationLogTbl
SET SentType = 'Send'
WHERE SentType = 'Send' OR SentType IS NULL OR SentType = '';

/* ── Step 3: Migrate data from Settings.ReminderLogTbl ─────────────────────── */
INSERT INTO Security.CommunicationLogTbl
  (OrgUID, CommType, Provider, RecipientType, RecipientUID, RecipientName,
   SentType, ReminderRuleUID, EntityUID, EntityType, ModuleUID,
   RecipientContact, Subject, Message, Status, ProviderResponse, SentBy, SentOn)
SELECT
  R.OrgUID,
  'Email'                AS CommType,
  ''                     AS Provider,
  'Customer'             AS RecipientType,
  0                      AS RecipientUID,
  ''                     AS RecipientName,
  R.SentType,            -- 'Manual' or 'Automatic'
  R.ReminderRuleUID,
  R.TransUID             AS EntityUID,
  'Invoice'              AS EntityType,
  103                    AS ModuleUID,
  R.ToEmail              AS RecipientContact,
  COALESCE(R.MailSubject, '') AS Subject,
  ''                     AS Message,
  'Sent'                 AS Status,
  'null'                 AS ProviderResponse,
  R.SentByUserUID        AS SentBy,
  R.SentAt               AS SentOn
FROM Settings.ReminderLogTbl R;

/* ── Step 4: Drop old table AFTER verifying migrated data ───────────────────
   Run this manually once you confirm:
     SELECT COUNT(*) FROM Security.CommunicationLogTbl WHERE SentType IN ('Manual','Automatic');
   matches:
     SELECT COUNT(*) FROM Settings.ReminderLogTbl;
─────────────────────────────────────────────────────────────────────────── */
-- DROP TABLE Settings.ReminderLogTbl;
