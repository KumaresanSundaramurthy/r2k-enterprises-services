/* ─────────────────────────────────────────────────────────────────────────────
   Communication Log — widen RecipientType column
   Problem: WorkflowEngineService inserts 'User' and 'Static' as RecipientType,
            but the original column only fits 'Customer' (too narrow).
   Fix:     Expand to VARCHAR(20) to cover Customer | User | Static.
   Safe to re-run — MODIFY is idempotent for VARCHAR widening.
   ───────────────────────────────────────────────────────────────────────────── */

ALTER TABLE Security.CommunicationLogTbl
  MODIFY COLUMN RecipientType VARCHAR(20) NULL;

/* ── Verify ──────────────────────────────────────────────────────────────────
   SHOW COLUMNS FROM Security.CommunicationLogTbl LIKE 'RecipientType';
   -- Type should show: varchar(20)
─────────────────────────────────────────────────────────────────────────── */
