-- Data Import Jobs table
CREATE TABLE IF NOT EXISTS `Security`.`ImportJobsTbl` (
  `ImportJobUID`   BIGINT       NOT NULL AUTO_INCREMENT,
  `OrgUID`         BIGINT       NOT NULL,
  `UserUID`        BIGINT       NOT NULL,
  `Module`         VARCHAR(50)  NOT NULL,
  `FileName`       VARCHAR(255) NOT NULL,
  `FilePath`       VARCHAR(500) NOT NULL,
  `DuplicateAction` VARCHAR(10) NOT NULL DEFAULT 'skip',
  `Status`         VARCHAR(20)  NOT NULL DEFAULT 'pending',
  `TotalRows`      INT          NOT NULL DEFAULT 0,
  `SuccessCount`   INT          NOT NULL DEFAULT 0,
  `SkippedCount`   INT          NOT NULL DEFAULT 0,
  `ErrorCount`     INT          NOT NULL DEFAULT 0,
  `ErrorDetails`   TEXT         DEFAULT NULL,
  `ColumnMapping`  TEXT         DEFAULT NULL,
  `CreatedOn`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `CompletedOn`    DATETIME     DEFAULT NULL,
  PRIMARY KEY (`ImportJobUID`),
  KEY `idx_import_org` (`OrgUID`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 AUTO_ID_CACHE=1;
