-- Migration: IsImport flag + ImportJobUID link on Customers, Vendors, Products
-- IsImport = 1 for records created via Data Import; 0 for manual inserts (default).
-- ImportJobUID links each imported record back to its import job in ImportJobsTbl.

ALTER TABLE `Customers`.`CustomerTbl`
  ADD COLUMN `IsImport`     TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `ImportJobUID` INT        NULL     DEFAULT NULL;

ALTER TABLE `Vendors`.`VendorTbl`
  ADD COLUMN `IsImport`     TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `ImportJobUID` INT        NULL     DEFAULT NULL;

ALTER TABLE `Products`.`ProductTbl`
  ADD COLUMN `IsImport`     TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `ImportJobUID` INT        NULL     DEFAULT NULL;

-- Rename columns in ImportJobsTbl (CreatedAt → CreatedOn, CompletedAt → CompletedOn)
-- Also split Status into two stages: 'processing' (job created) → 'completed' (after all rows done)
ALTER TABLE `Security`.`ImportJobsTbl`
  CHANGE COLUMN `CreatedAt`   `CreatedOn`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHANGE COLUMN `CompletedAt` `CompletedOn` DATETIME DEFAULT NULL;
