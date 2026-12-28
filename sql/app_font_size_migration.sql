-- Organization-wide base font size (Settings > Appearance > Font Size), in px.
-- Allowed values: 11-18. Default 13 keeps the existing ERP typography unchanged.
ALTER TABLE `Settings`.`OrgSettingsTbl`
  ADD COLUMN `appFontSize` TINYINT UNSIGNED NOT NULL DEFAULT 13 AFTER `appSurface`;
