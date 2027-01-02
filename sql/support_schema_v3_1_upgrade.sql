-- Upgrades the original Support schema to v3.1 (run once)
ALTER TABLE `Support`.`SupportTicketsTbl` RENAME COLUMN `AssignedToUserUID` TO `AssignedToAgentUID`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `ClientRequestId` VARCHAR(64) NULL AFTER `TicketNumber`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `ParentTicketUID` BIGINT UNSIGNED NULL AFTER `ClientRequestId`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `MergedIntoTicketUID` BIGINT UNSIGNED NULL AFTER `ParentTicketUID`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `OrgName` VARCHAR(200) NOT NULL DEFAULT '' AFTER `OrgUID`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `CreatedByName` VARCHAR(150) NOT NULL DEFAULT '' AFTER `CreatedByUserUID`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `CreatedByEmail` VARCHAR(200) NOT NULL DEFAULT '' AFTER `CreatedByName`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `AssignedToName` VARCHAR(150) NULL AFTER `AssignedToAgentUID`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `FirstResponseBreachedOn` DATETIME NULL AFTER `FirstRespondedOn`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `ResolutionBreachedOn` DATETIME NULL AFTER `FirstResponseBreachedOn`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `ReminderSentOn` DATETIME NULL AFTER `ResolutionBreachedOn`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `WaitingNudgeSentOn` DATETIME NULL AFTER `ReminderSentOn`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `StatusChangedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `ReopenedCount`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL AFTER `IsDeleted`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportTicketsTbl` ADD UNIQUE INDEX `uq_client_request` (`OrgUID`,`ClientRequestId`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_org_creator_unread` (`OrgUID`,`CreatedByUserUID`,`IsDeleted`,`UnreadByUser`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_cron_resolved` (`Status`,`IsDeleted`,`ResolvedOn`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_cron_sla_resolution` (`Status`,`IsDeleted`,`ResolutionBreachedOn`,`ResolutionDueOn`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_cron_sla_response` (`Status`,`IsDeleted`,`FirstResponseBreachedOn`,`FirstResponseDueOn`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_cron_waiting` (`Status`,`IsDeleted`,`StatusChangedOn`);
ALTER TABLE `Support`.`SupportTicketsTbl` ADD INDEX `idx_rate_limit_create` (`CreatedByUserUID`,`CreatedOn`);
ALTER TABLE `Support`.`SupportTicketsTbl` DROP INDEX `idx_org_creator`;
ALTER TABLE `Support`.`SupportTicketMessagesTbl` ADD COLUMN `SenderScope` ENUM('TenantUser','PlatformAdmin','System') NOT NULL DEFAULT 'TenantUser' AFTER `SenderUserUID`;
ALTER TABLE `Support`.`SupportTicketMessagesTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL AFTER `IsDeleted`;
ALTER TABLE `Support`.`SupportTicketMessagesTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportTicketMessagesTbl` ADD COLUMN `UpdatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER `UpdatedBy`;
ALTER TABLE `Support`.`SupportTicketMessagesTbl` ADD INDEX `idx_rate_limit_reply` (`SenderScope`,`SenderUserUID`,`CreatedOn`);
ALTER TABLE `Support`.`SupportTicketAttachmentsTbl` ADD COLUMN `UploadedByScope` ENUM('TenantUser','PlatformAdmin') NOT NULL DEFAULT 'TenantUser' AFTER `UploadedByUserUID`;
ALTER TABLE `Support`.`SupportTicketAttachmentsTbl` ADD COLUMN `PurgedFromR2On` DATETIME NULL AFTER `IsDeleted`;
ALTER TABLE `Support`.`SupportTicketAttachmentsTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL AFTER `PurgedFromR2On`;
ALTER TABLE `Support`.`SupportTicketAttachmentsTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportTicketAttachmentsTbl` ADD COLUMN `UpdatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER `UpdatedBy`;
ALTER TABLE `Support`.`SupportTicketEventsTbl` ADD COLUMN `ActorScope` ENUM('TenantUser','PlatformAdmin','System') NOT NULL DEFAULT 'TenantUser' AFTER `ActorUserUID`;
ALTER TABLE `Support`.`SupportTicketEventsTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL AFTER `NewValue`;
ALTER TABLE `Support`.`SupportTicketEventsTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportTicketEventsTbl` ADD COLUMN `UpdatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER `UpdatedBy`;
ALTER TABLE `Support`.`SupportTicketCountersTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `LastSeq`;
ALTER TABLE `Support`.`SupportTicketCountersTbl` ADD COLUMN `CreatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `CreatedBy`;
ALTER TABLE `Support`.`SupportTicketCountersTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportSlaPoliciesTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `IsActive`;
ALTER TABLE `Support`.`SupportSlaPoliciesTbl` ADD COLUMN `CreatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `CreatedBy`;
ALTER TABLE `Support`.`SupportSlaPoliciesTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportSlaPoliciesTbl` ADD COLUMN `UpdatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER `UpdatedBy`;
ALTER TABLE `Support`.`SupportCannedResponsesTbl` ADD COLUMN `CreatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `IsActive`;
ALTER TABLE `Support`.`SupportCannedResponsesTbl` ADD COLUMN `UpdatedBy` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `CreatedOn`;
ALTER TABLE `Support`.`SupportCannedResponsesTbl` ADD COLUMN `UpdatedOn` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER `UpdatedBy`;
CREATE TABLE `Support`.`SupportPresignLogTbl` (
  `LogUID`     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `OrgUID`     INT UNSIGNED    NOT NULL,
  `UserUID`    INT UNSIGNED    NOT NULL,
  `FileCount`  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `Scope`      ENUM('TenantUser','PlatformAdmin') NOT NULL DEFAULT 'TenantUser', -- agent IDs can equal user IDs
  `ObjectKeys` JSON            NOT NULL,  -- keys issued, used by the abandoned-upload cleanup
  `CleanedOn`  DATETIME        NULL,
  `CreatedBy`  INT UNSIGNED    NOT NULL,
  `CreatedOn`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `UpdatedBy`  INT UNSIGNED    NOT NULL,
  `UpdatedOn`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`LogUID`),
  KEY `idx_presign_rl` (`Scope`, `UserUID`, `CreatedOn`),
  KEY `idx_presign_cleanup` (`CleanedOn`, `CreatedOn`)
) ENGINE=InnoDB AUTO_ID_CACHE = 1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
