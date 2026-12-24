/* Add InvoiceDueDays to Settings.TransactionSettingsTbl
   Default 30 days — new invoices auto-set due date = invoice date + 30 days.
   Run once; idempotent via IF NOT EXISTS equivalent (ALTER IGNORE). */

ALTER TABLE Settings.TransactionSettingsTbl
  ADD COLUMN IF NOT EXISTS InvoiceDueDays INT NOT NULL DEFAULT 30;
