/* Add EnableCostCenter to Settings.TransactionSettingsTbl
   Controls whether the Cost Center dropdown appears on transaction create/edit forms.
   Default 0 (hidden) — enable per org via Transaction General Settings. */

ALTER TABLE Settings.TransactionSettingsTbl
  ADD COLUMN IF NOT EXISTS EnableCostCenter TINYINT(1) NOT NULL DEFAULT 0;
