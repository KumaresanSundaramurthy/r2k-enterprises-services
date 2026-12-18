-- Security.NotificationsTbl — per-user in-app notifications
-- Run once; it is idempotent.
CREATE TABLE IF NOT EXISTS Security.NotificationsTbl (
  NotificationUID  BIGINT        NOT NULL AUTO_INCREMENT PRIMARY KEY,
  OrgUID           INT           NOT NULL,
  UserUID          INT           NOT NULL,
  Title            VARCHAR(200)  NOT NULL,
  Body             TEXT          NULL,
  EntityType       VARCHAR(50)   NULL,
  EntityUID        BIGINT        NULL,
  IsRead           TINYINT(1)    NOT NULL DEFAULT 0,
  CreatedBy        INT           NULL,
  CreatedOn        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UpdatedOn        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_user_unread (OrgUID, UserUID, IsRead),
  INDEX idx_user_list   (OrgUID, UserUID, CreatedOn)
);
