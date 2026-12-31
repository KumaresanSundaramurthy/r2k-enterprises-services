# Phase 2 — `Organisation` Database, `organisation` & `branches` Modules (1:1 Mirror)

> **Status**: Migrated to MongoDB Atlas, Wired into NestJS & Verified (`allRows=EXACT`)  
> **Scope**: Remaining **8 `Organisation` tables** migrated (all **12 / 12** `Organisation` collections now live on Atlas!)  
> **Modules Switched**: `src/modules/organisation/`, `src/modules/branches/`, `src/libraries/org-info-cache/`, `src/core/org/org-settings.service.ts`

---

## 1. Overview

Phase 2 completes the 1:1 mirror of the entire `Organisation` database on MongoDB Atlas and switches the `organisation` and `branches` modules (plus the shared `OrgInfoCacheService` and `OrgSettingsService` org reads) from MySQL to MongoDB Atlas with ACID transactions.

- **Exact DB name**: `Organisation`
- **Exact collection names**: identical to MySQL tables (`OrganisationTbl`, `OrgAddressTbl`, `BranchesTbl`, `OrgBankAccountsTbl`, `CostCenterTbl`, `DepartmentTbl`, `DesignationTbl`, `HolidayTbl`, plus Phase 1's 4 type tables)
- **Exact PascalCase field names** and native BSON types (`boolean`, `number`, `Date`, `string`, `null`)
- **Numeric IDs**: generated atomically from `Organisation.counters` (`OrgAddressUID`, `BranchUID`, etc.)

---

## 2. Architecture & Diagrams

### 2.1 Data Flow & Remaining Temporary MySQL Bridges

```mermaid
flowchart LR
  CI3["CI3 ERP / Frontend"] -->|HTTP + JWT| ORG["OrganisationController / OrganisationPublicController"]
  CI3 -->|HTTP + JWT| BR["BranchesController / BranchSessionController"]

  ORG --> ORGREPO["OrganisationRepository"]
  BR --> BRREPO["BranchesRepository"]

  ORGREPO --> MONGO_ORG["MongoDB Atlas: Organisation.*"]
  ORGREPO --> MONGO_GLOB["MongoDB Atlas: Global.TimezoneTbl"]
  ORGREPO -.->|"Temp until Phase 5"| MYSQL_SET["MySQL: Settings.OrgSettingsTbl"]

  BRREPO --> MONGO_ORG
  BRREPO -.->|"Temp until Phase 7"| MYSQL_TRX["MySQL: Transaction.* (hasLinkedRecords)"]

  ORG --> REDIS["Upstash Redis (org-info, org-dispatch-addresses-shipping)"]
  BR --> REDIS2["Upstash Redis (active session branch switch)"]
```

### 2.2 Entity Relationships (`Organisation` DB — All 12 Collections)

```mermaid
erDiagram
  OrganisationTbl ||--o{ OrgAddressTbl : "OrgUID"
  OrganisationTbl ||--o{ BranchesTbl : "OrgUID"
  OrganisationTbl ||--o{ OrgBankAccountsTbl : "OrgUID"
  OrganisationTbl ||--o{ CostCenterTbl : "OrgUID"
  OrganisationTbl ||--o{ DepartmentTbl : "OrgUID"
  OrganisationTbl ||--o{ DesignationTbl : "OrgUID"
  OrganisationTbl ||--o{ HolidayTbl : "OrgUID"

  OrgBusinessTypeTbl ||--o{ OrganisationTbl : "OrgBussTypeUID"
  OrgIndustryTypeTbl ||--o{ OrganisationTbl : "OrgIndTypeUID"
  OrgBusinessRegTypeTbl ||--o{ OrganisationTbl : "OrgBusRegTypeUID"
  BranchTypesTbl ||--o{ BranchesTbl : "BranchTypeUID"

  OrganisationTbl {
    number OrgUID PK
    number SectorUID
    string OrgToken
    string Name
    string BrandName
    string ShortCode
    string MobileNumber "partial unique"
    string EmailAddress "partial unique"
    string GSTIN "partial unique"
    number TimezoneUID "→ Global.TimezoneTbl"
    boolean GSTINValidation
    boolean IsEmailVerified
    boolean IsOnboardingComplete
    boolean IsActive
    boolean IsDeleted
  }

  OrgAddressTbl {
    number OrgAddressUID PK
    number OrgUID
    string AddressType "Billing | Shipping"
    string Line1
    string Line2
    string Pincode
    number City
    string CityText
    number State
    string StateText
    boolean IsActive
    boolean IsDeleted
  }

  BranchesTbl {
    number BranchUID PK
    number OrgUID
    string Name
    string BranchCode
    number BranchTypeUID
    boolean IsHeadOffice
    boolean IsWarehouse
    boolean IsDispatchPoint
    boolean IsSalesPoint
    boolean IsServiceCenter
    boolean IsActive
    boolean IsDeleted
  }
```

### 2.3 Write Transaction Flow — `POST /api/organisation/updateOrgForm`

```mermaid
sequenceDiagram
  participant Client as CI3 / Browser
  participant Ctrl as OrganisationController
  participant Write as OrganisationWriteService
  participant R2 as Cloudflare R2 / S3
  participant Mongo as MongoDB Atlas (ACID Transaction)
  participant Redis as Upstash Redis

  Client->>Ctrl: POST /api/organisation/updateOrgForm (+ optional UploadImage)
  Ctrl->>Write: updateOrganisation(form, ctx, logo)
  Write->>Write: orgFormValidator.validate(form)
  opt logo uploaded
    Write->>R2: Upload logo image (before DB transaction)
  end
  Write->>Mongo: withTransaction()
  Mongo->>Mongo: updateOne OrganisationTbl (fails if OrgUID not found)
  opt BillAddrLine1 filled
    Mongo->>Mongo: update or insert Billing OrgAddressTbl (nextId OrgAddressUID)
  end
  loop ShipAddresses[]
    Mongo->>Mongo: update (UID > 0) or insert (UID == 0) Shipping OrgAddressTbl
  end
  loop DelShipUIDs[]
    Mongo->>Mongo: soft-delete (IsDeleted=true, IsActive=false)
  end
  Mongo-->>Write: Commit
  Write->>Redis: OrgInfoCacheService.refresh(orgUID) (busts org-info + dispatch cache)
  Write-->>Client: { Error: false, Message, BillAddrUID, ShipAddresses[] }
```

### 2.4 Branch Head-Office Flow — `POST /api/branches/save` & `setHeadOffice`

```mermaid
sequenceDiagram
  participant Client as CI3 / Browser
  participant Svc as BranchesService
  participant Repo as BranchesRepository
  participant Mongo as MongoDB Atlas (ACID Transaction)

  Client->>Svc: save(form, ctx) / setHeadOffice(dto, ctx)
  Svc->>Repo: exists(orgUID, branchUID) [on update / setHeadOffice]
  Svc->>Repo: codeExists(orgUID, BranchCode, excludeUID) [on save]
  Svc->>Mongo: withTransaction()
  opt IsHeadOffice == true
    Mongo->>Mongo: updateMany BranchesTbl set IsHeadOffice=false for orgUID
  end
  Mongo->>Mongo: insertOne (nextId BranchUID) or updateOne BranchesTbl
  Mongo-->>Svc: Commit
  Svc-->>Client: { Error: false, Message, BranchUID }
```

---

## 3. All 12 `Organisation` Collections & Indexes

| Collection | Phase | PK (`uq_*`) | Secondary / Partial Unique Indexes | Rows | Max PK / Counter |
| --- | --- | --- | --- | ---: | ---: |
| `OrganisationTbl` | 2 | `OrgUID` | Partial unique on `MobileNumber`, `EmailAddress`, `GSTIN` (`$type: "string", $gt: ""`); `{ IsActive: 1, IsDeleted: 1 }`; `{ OrgToken: 1 }`; `{ SectorUID: 1 }` | 6 | 126 |
| `OrgAddressTbl` | 2 | `OrgAddressUID` | `{ OrgUID: 1, AddressType: 1, IsActive: 1, IsDeleted: 1 }` | 50 | 83 |
| `BranchesTbl` | 2 | `BranchUID` | `{ OrgUID: 1, IsDeleted: 1, IsHeadOffice: -1, Name: 1 }`; `{ OrgUID: 1, BranchCode: 1, IsDeleted: 1 }`; `{ BranchTypeUID: 1 }` | 9 | 128 |
| `OrgBankAccountsTbl` | 2 | `BankAccountUID` | `{ OrgUID: 1, IsDeleted: 1, IsActive: 1 }` | 5 | 6 |
| `CostCenterTbl` | 2 | `CostCenterUID` | `{ OrgUID: 1, IsDeleted: 1, IsActive: 1 }` | 1 | 1 |
| `DepartmentTbl` | 2 | `DepartmentUID` | `{ OrgUID: 1, IsDeleted: 1, IsActive: 1 }` | 7 | 7 |
| `DesignationTbl` | 2 | `DesignationUID` | `{ OrgUID: 1, IsDeleted: 1, IsActive: 1 }` | 6 | 6 |
| `HolidayTbl` | 2 | `HolidayUID` | `{ OrgUID: 1, IsDeleted: 1, HolidayDate: 1 }` | 2 | 2 |
| `BranchTypesTbl` | 1 | `BranchTypeUID` | `{ Code: 1 }` (unique); `{ IsActive: 1, IsDeleted: 1, SortOrder: 1 }` | 30 | 30 |
| `OrgBusinessRegTypeTbl` | 1 | `OrgBusRegTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 8 | 8 |
| `OrgBusinessTypeTbl` | 1 | `OrgBussTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 13 | 13 |
| `OrgIndustryTypeTbl` | 1 | `OrgIndTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 58 | 58 |

> **Why partial unique indexes on `OrganisationTbl`?** 4 of the 6 organisations have `GSTIN: null`. A plain unique index would reject the second `null`, whereas `partialFilterExpression: { GSTIN: { $type: "string", $gt: "" } }` enforces uniqueness only on non-empty values (matching MySQL's `UNIQUE` + `NULL` behavior).

---

## 4. Complete API Endpoint Reference

### 4.1 `OrganisationPublicController` (`/api/organisation` — currently no guard, see §6)
| Method | Path | Params / Query | Response Payload | Use Case |
| --- | --- | --- | --- | --- |
| `GET` | `/api/organisation/getOrgInfo` | `orgId` | `{ Error, Name, BrandName, Logo, GSTIN, MobileNumber, EmailAddress, ShortCode, OrgToken, Line1, Line2, CityText, StateText, Pincode }` | Receipt/print header (Redis-cached) |
| `GET` | `/api/organisation/getDispatchAddresses` | `orgId` | `{ Error, ...[] }` (shipping addresses + `OrgName`) | Transaction form dispatch dropdown (Redis-cached) |
| `GET` | `/api/organisation/getOrgVerificationStatus` | `orgId` | `{ Error, IsEmailVerified, EmailAddress }` | OAuth login email-verified gate |
| `GET` | `/api/organisation/getOrgShortCode` | `orgId` | `{ Error, ShortCode }` | Onboarding prefill |
| `GET` | `/api/organisation/checkOrgMobileExists` | `orgId`, `mobile` | `{ Error, Exists: boolean }` | Duplicate mobile check excluding current org |
| `GET` | `/api/organisation/checkOrgGSTINExists` | `orgId`, `gstin?` | `{ Error, Exists: boolean }` | Duplicate GSTIN check excluding current org |

### 4.2 `OrganisationController` (`/api/organisation` — `CiJwtGuard`)
| Method | Path | Params / Body / Files | Response Payload | Use Case |
| --- | --- | --- | --- | --- |
| `GET` | `/api/organisation/getOrganisationDetails` | `orgId` | `{ Error, EditOrgData, BillOrgAddrData, ShipOrgAddrList, MaxShippingAddr }` | Settings → Organisation page load |
| `GET` | `/api/organisation/getBusinessTypes` | — | `{ Error, Data: [{ OrgBussTypeUID, Name }] }` | Business type select |
| `GET` | `/api/organisation/getIndustryTypes` | — | `{ Error, Data: [{ OrgIndTypeUID, Name }] }` | Industry type select |
| `GET` | `/api/organisation/getBusRegTypes` | — | `{ Error, Data: [{ OrgBusRegTypeUID, Name }] }` | Registration type select |
| `POST` | `/api/organisation/updateOrgForm` | `orgId`, `userId`, org fields, `BillAddr*`, `ShipAddresses` JSON, `DelShipUIDs` JSON, optional `UploadImage` | `{ Error, Message, BillAddrUID, ShipAddresses[] }` | Save org profile, logo, billing & shipping addresses atomically |
| `POST` | `/api/organisation/addShipAddress` | `orgId`, `userId`, `Line1*`, `Line2`, `CityId`, `CityText`, `StateId`, `StateText`, `Pincode` | `{ Error, Message, OrgAddressUID, NewCount, MaxShip, Address }` | Add dispatch address (enforces `MaxShippingAddr`) |
| `POST` | `/api/organisation/updateShipAddress` | Same + `OrgAddressUID*` | `{ Error, Message, OrgAddressUID, Address }` | Edit dispatch address |

### 4.3 `BranchesController` & `BranchSessionController` (`/api/branches`)
| Method | Path | Guard | Params / Body | Response Payload | Use Case |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/branches/getPageDetails/:pageNo` | `CiJwtGuard` | `orgId`, `pageNo`, `RowLimit?`, `Filter?` (`{ Search }`) | `{ Error, Data, TotalCount, PageNo, RowLimit }` | Paginated list, head office first; search matches `Name`/`BranchCode`/`GSTIN` |
| `GET` | `/api/branches/getBranchTypes` | `CiJwtGuard` | — | `{ Error, Data: [{ BranchTypeUID, Name }] }` | Active branch type dropdown |
| `POST` | `/api/branches/save` | `CiJwtGuard` | `orgId`, `userId`, `BranchUID?`, `Name*`, `BranchCode*`, address/contact/GST/PAN, flags (`IsHeadOffice`, `IsWarehouse`, `IsDispatchPoint`, `IsSalesPoint`, `IsServiceCenter`) | `{ Error, Message, BranchUID }` | Create (`BranchUID=0`) or update branch |
| `POST` | `/api/branches/toggleStatus` | `CiJwtGuard` | `orgId`, `userId`, `BranchUID*`, `IsActive` (current) | `{ Error, Message }` | Flip branch active status |
| `POST` | `/api/branches/delete` | `CiJwtGuard` | `orgId`, `userId`, `BranchUID*` | `{ Error, Message }` | Soft-delete (blocked if linked `Transaction.*` rows exist) |
| `POST` | `/api/branches/setHeadOffice` | `CiJwtGuard` | `orgId`, `userId`, `BranchUID*` | `{ Error, Message }` | Atomically switch head office |
| `POST` | `/api/branches/switchBranch` | `ErpSessionGuard` | `BranchUID*` | `{ Error, Message, BranchUID, BranchName, BranchCode }` | Navbar branch switcher (updates Redis session + cookie) |

---

## 5. Pre-Existing Bugs Fixed in Phase 2
| File | Issue Found | Fix Applied |
| --- | --- | --- |
| `organisation-form.ts` | `buildOrganisationRow()` hardcoded `CountryCode: "+91", CountryISO2: "IN"` despite validating them from the form, and stored numeric UIDs as strings. | Reads posted `CountryCode`/`CountryISO2` (defaulting only when empty), converts UIDs to `number \| null`, sets `UpdatedOn: new Date()`. |
| `organisation-write.service.ts` | `updateShipAddress()` ignored the matched row count, silently returning success for missing/cross-org `OrgAddressUID`. | Checks `matchedCount`; throws `CiValidationError("Shipping address not found.")` if 0. |
| `organisation-write.service.ts` | `updateOrganisation()` didn't check if `OrgUID` existed, and soft-deleting a shipping address left `IsActive` as `true`. | Verifies org matched count inside transaction; sets both `IsDeleted: true, IsActive: false` on soft delete. |
| `branches.repository.ts` | `branchTypes()` returned inactive & soft-deleted branch types. | Filters `{ IsActive: true, IsDeleted: false }`. |
| `branches.service.ts` | `toggleStatus`, `delete`, `setHeadOffice`, and `save` (update path) didn't verify the branch exists in the caller's org. | Checks `repo.exists()` / `matchedCount` and throws `CiValidationError("Branch not found.")`. |
| `branches.service.ts` | Flags (`IsHeadOffice`, `IsWarehouse`, etc.) saved as `0`/`1` integers instead of native booleans. | Stored as native BSON `boolean`s; `save` also returns `BranchUID` for easier testing/verification. |

---

## 6. Deferred Security Note (`OrganisationPublicController`)
- The 6 endpoints on `OrganisationPublicController` currently have **no guard**.
- Checked live CI3 callers: `rishika2kenterprises/application/controllers/Onboarding.php:26` (`getOrgShortCode`) and `rishika2kenterprises/application/helpers/services_helper.php:149` (`getOrgInfo`).
- **Action planned when updating CI3**: Switch those CI3 calls to send the short-lived `CiServerGuard` token, then add `@UseGuards(CiServerGuard)` to `OrganisationPublicController` so unauthenticated external callers cannot query org email/mobile/GSTIN info.

---

## 7. Live Verification Summary (2026-12-30)
- **Migration & full every-row parity**: **8 / 8 `MATCH`**, `nullPK=0`, **`allRows=EXACT`** across all 86 rows.
- **Counters synced (`Organisation.counters` — 12 keys total)**: `BankAccountUID=6`, `BranchTypeUID=30`, `BranchUID=128`, `CostCenterUID=1`, `DepartmentUID=7`, `DesignationUID=6`, `HolidayUID=2`, `OrgAddressUID=83`, `OrgBusRegTypeUID=8`, `OrgBussTypeUID=13`, `OrgIndTypeUID=58`, `OrgUID=126`.
- **Atlas `Organisation` `dbStats`**: `13` collections (12 + `counters`), `data=0.052 MB`, `disk=0.129 MB`, `indexes=0.395 MB`.
- **Live query smoke test (`OrgUID=1`)**: Correctly returned org (`Rishika 2K Enterprises`), timezone (`Asia/Kolkata` from `Global.TimezoneTbl`), billing address, 2 shipping addresses, and 3 branches sorted head-office-first (`R2K Spare Parts`).
- **TypeScript check**: `tsc --noEmit` exited with code `0`.

---

## 8. CLI Commands & Post-Test Verification Checklist

```bash
# Dry-run / run / verify-only migration
npx ts-node --transpile-only tools/migrate/phase2-organisation.ts --dry-run
npx ts-node --transpile-only tools/migrate/phase2-organisation.ts
npx ts-node --transpile-only tools/migrate/phase2-organisation.ts --verify-only

# Full field-by-field MySQL ↔ MongoDB parity + counters + dbStats
npx ts-node --transpile-only tools/verify/phase2-organisation.ts

# Inspect live MongoDB docs after your manual API test (shows exact inserted/updated fields!)
npx ts-node --transpile-only tools/verify/phase2-organisation.ts --org=1
npx ts-node --transpile-only tools/verify/phase2-organisation.ts --org=1 --table=BranchesTbl
```

- [x] Migrated all remaining 8 `Organisation` tables (12/12 complete).
- [x] Verified `allRows=EXACT`, `nullPK=0`, and all 12 `Organisation.counters`.
- [x] Switched `organisation`, `branches`, `OrgInfoCacheService`, and `OrgSettingsService` reads to MongoDB Atlas.
- [x] Fixed 6 bugs in `organisation` / `branches` write & read paths.
- [x] `tsc --noEmit` passes cleanly.
- [ ] **Manual test (you + me)**: test `updateOrgForm`, `addShipAddress`, `updateShipAddress`, `branches/save`, `toggleStatus`, `setHeadOffice`, and run `--org=<OrgUID>` to confirm every inserted/updated field in Atlas!
