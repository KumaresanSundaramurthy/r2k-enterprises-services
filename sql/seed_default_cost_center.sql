/* Add IsDefault column to CostCenterTbl (run once). */
ALTER TABLE Organisation.CostCenterTbl
  ADD COLUMN IF NOT EXISTS IsDefault TINYINT(1) NOT NULL DEFAULT 0;

/* Seed a default "General" cost center for every org that has none yet.
   Safe to run multiple times — only inserts where no cost center exists. */
INSERT INTO Organisation.CostCenterTbl
  (OrgUID, Name, Description, IsActive, IsDefault, IsDeleted, CreatedBy, UpdatedBy, CreatedOn, UpdatedOn)
SELECT
  o.OrgUID,
  'General',
  'Default cost center',
  1,
  1,
  0,
  0,
  0,
  NOW(),
  NOW()
FROM Organisation.OrganisationTbl o
WHERE NOT EXISTS (
  SELECT 1
  FROM Organisation.CostCenterTbl c
  WHERE c.OrgUID = o.OrgUID AND c.IsDeleted = 0
);
