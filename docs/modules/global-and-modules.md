# Phase 1 — `Global`, `Modules` & `Organisation` Reference Tables (1:1 Mirror)

> **Status**: Migrated & Verified on MongoDB Atlas (1:1 Mirror Mode)  
> **Scope**: **28 MySQL tables → 28 MongoDB collections** (exact same DB names, collection names, and PascalCase field names)  
> **Geo Tables**: **Option B** — 100% of columns mirrored, including `translations`  
> **Atlas Storage Total**: `86.49 MB` (disk + indexes) out of Atlas M0's `512 MB` limit

---

## 1. Overview & Architecture

Phase 1 mirrors every reference and module-registry table from TiDB Cloud MySQL into MongoDB Atlas with **1:1 structural fidelity**:
- **Exact DB names**: `Global`, `Modules`, `Organisation`
- **Exact collection names**: identical to MySQL table names (e.g., `Global.TaxDetailsTbl`, `Global.CitiesTbl`, `Modules.MainMenusTbl`, `Organisation.BranchTypesTbl`)
- **Exact field names**: PascalCase / original MySQL column names preserved so JSON responses remain 1:1 compatible with CI3 and the UI
- **Native MongoDB BSON types**: best-fit native types instead of stringified MySQL values
- **Numeric IDs preserved**: per-database `counters` collection (`Global.counters`, `Modules.counters`, `Organisation.counters`) for auto-increment IDs and cross-table references / `$lookup` joins

### 1.1 Exact 1:1 Database & Collection Map

```mermaid
flowchart LR
  subgraph G["Global DB (16 tables + counters)"]
    G1["DiscountTypeTbl (2)"]
    G2["GroupTypesTbl (13)"]
    G3["PaymentTypesTbl (8)"]
    G4["PrimaryUnitTbl (128)"]
    G5["ProductTaxTbl (2)"]
    G6["ProductTypeTbl (2)"]
    G7["SalutationTbl (7)"]
    G8["StorageTypeTbl (4)"]
    G9["TaxDetailsTbl (12)"]
    G10["TdsSectionTbl (31)"]
    G11["TimezoneTbl (418)"]
    G12["RegionsTbl (6)"]
    G13["SubRegionsTbl (22)"]
    G14["CountriesTbl (250)"]
    G15["StatesTbl (5,308)"]
    G16["CitiesTbl (154,223)"]
  end

  subgraph M["Modules DB (8 tables + counters)"]
    M1["AttachmentSlotConfigTbl (8)"]
    M2["ModuleTbl (74)"]
    M3["SectorMainMenusTbl (15)"]
    M4["SectorSubMenusTbl (47)"]
    M5["MainMenusTbl (88)"]
    M6["SubMenusTbl (262)"]
    M7["SectorModuleActionsTbl (388)"]
    M8["SectorTabsTbl (76)"]
  end

  subgraph O["Organisation DB (4 ref tables + counters)"]
    O1["BranchTypesTbl (30)"]
    O2["OrgBusinessRegTypeTbl (8)"]
    O3["OrgBusinessTypeTbl (13)"]
    O4["OrgIndustryTypeTbl (58)"]
  end
```

### 1.2 Reference Relationships (for `$lookup` Joins)

```mermaid
erDiagram
  RegionsTbl ||--o{ SubRegionsTbl : "id → region_id"
  RegionsTbl ||--o{ CountriesTbl : "id → region_id"
  SubRegionsTbl ||--o{ CountriesTbl : "id → subregion_id"
  CountriesTbl ||--o{ StatesTbl : "id → country_id / iso2 → country_code"
  StatesTbl ||--o{ CitiesTbl : "id → state_id / iso2 → state_code"
  CountriesTbl ||--o{ CitiesTbl : "id → country_id / iso2 → country_code"

  ModuleTbl ||--o{ ModuleTbl : "ModuleUID → ParentModuleUID"
  ModuleTbl ||--o{ AttachmentSlotConfigTbl : "ModuleUID"
  ModuleTbl ||--o{ SectorMainMenusTbl : "ModuleUID"
  ModuleTbl ||--o{ SectorSubMenusTbl : "ModuleUID"
  ModuleTbl ||--o{ MainMenusTbl : "ModuleUID"
  ModuleTbl ||--o{ SubMenusTbl : "ModuleUID"
  ModuleTbl ||--o{ SectorModuleActionsTbl : "ModuleUID"
  ModuleTbl ||--o{ SectorTabsTbl : "ModuleUID"
  SectorMainMenusTbl ||--o{ SectorSubMenusTbl : "SectorMainMenuUID"
  MainMenusTbl ||--o{ SubMenusTbl : "MainMenuUID"
```

### 1.3 Migration & Verification Sequence

```mermaid
sequenceDiagram
  participant Script as phase1-global-modules.ts
  participant MySQL as TiDB Cloud MySQL
  participant Mongo as MongoDB Atlas (Multi-DB)
  participant Verify as verify/phase1-global-modules.ts

  loop Each of 28 tables
    Script->>MySQL: Read information_schema.COLUMNS
    Script->>Mongo: Ensure unique PK index + secondary indexes
    Script->>MySQL: Keyset-batched SELECT * (1500–2500 rows/batch)
    Script->>Script: Convert MySQL values → native BSON types
    Script->>Mongo: bulkWrite updateOne upsert by PK (idempotent)
    Script->>Mongo: counters.$max sync (if auto_increment numeric PK)
  end
  Script->>MySQL: COUNT(*) per table
  Script->>Mongo: countDocuments() per collection
  Verify->>MySQL: Fetch sample row per table
  Verify->>Mongo: Fetch same doc by PK & compare every field/type
  Verify->>Mongo: Run dbStats per database
```

---

## 2. MySQL → MongoDB BSON Type Conversion Rules

| MySQL Type | MongoDB BSON Type | Notes |
| --- | --- | --- |
| `BIT(1)`, `TINYINT(1)` | `Boolean` | `1`/`"1"` → `true`, `0`/`"0"` → `false`, `NULL` → `null` |
| `TINYINT`, `SMALLINT`, `MEDIUMINT`, `INT`, `BIGINT`, `DECIMAL`, `FLOAT`, `DOUBLE` | `Number` (`int32`/`int64`/`double`) | Preserves numeric sorting & math |
| `DATETIME`, `TIMESTAMP`, `DATE` | `Date` (UTC) | `0000-00-00` → `null` |
| `JSON` | `Object` / `Array` | Parsed native JSON |
| `VARCHAR`, `CHAR`, `TEXT`, `ENUM` | `String` | Stored verbatim (incl. `translations` JSON text on geo tables) |
| `NULL` | `null` | Preserved explicitly |

---

## 3. Complete Table Mapping (All 28 Tables)

### 3.1 `Global` Database (16 Collections + `counters`)
| Collection (`Global.*`) | PK (`uq_*`) | Secondary Indexes | Rows | Max PK | Counter Key |
| --- | --- | --- | ---: | ---: | --- |
| `DiscountTypeTbl` | `DiscountTypeUID` | `{ Name: 1 }` (unique) | 2 | 2 | `DiscountTypeUID` |
| `GroupTypesTbl` | `TypeUID` | `{ Module: 1, IsActive: 1, SortOrder: 1 }` | 13 | 13 | `TypeUID` |
| `PaymentTypesTbl` | `PaymentTypeUID` | `{ Code: 1 }` (unique) | 8 | 8 | `PaymentTypeUID` |
| `PrimaryUnitTbl` | `PrimaryUnitUID` | `{ Name: 1 }` (unique), `{ ShortName: 1 }` (unique) | 128 | 133 | `PrimaryUnitUID` |
| `ProductTaxTbl` | `ProductTaxUID` | `{ Name: 1 }` (unique) | 2 | 2 | `ProductTaxUID` |
| `ProductTypeTbl` | `ProductTypeUID` | `{ Name: 1 }` (unique) | 2 | 2 | `ProductTypeUID` |
| `SalutationTbl` | `SalutationUID` | `{ IsActive: 1, IsDeleted: 1, Sorting: 1 }` | 7 | 7 | `SalutationUID` |
| `StorageTypeTbl` | `StorageTypeUID` | `{ Name: 1 }` (unique) | 4 | 4 | `StorageTypeUID` |
| `TaxDetailsTbl` | `TaxDetailsUID` | `{ Percentage: 1 }` (unique), `{ TaxName: 1 }` (unique) | 12 | 13 | `TaxDetailsUID` |
| `TdsSectionTbl` | `TdsSectionUID` | `{ SectionCode: 1 }` | 31 | 31 | `TdsSectionUID` |
| `TimezoneTbl` | `TimezoneUID` | `{ CountryCode: 1, Timezone: 1 }` | 418 | 418 | `TimezoneUID` |
| `RegionsTbl` | `id` | `{ flag: 1, name: 1 }` | 6 | 6 | `id` *(shared — see §6)* |
| `SubRegionsTbl` | `id` | `{ region_id: 1, flag: 1, name: 1 }` | 22 | 22 | `id` *(shared — see §6)* |
| `CountriesTbl` | `id` | `{ iso2: 1 }`, `{ flag: 1, name: 1 }`, `{ region_id: 1 }`, `{ subregion_id: 1 }` | 250 | 250 | `id` *(shared — see §6)* |
| `StatesTbl` | `id` | `{ country_code: 1, flag: 1, name: 1 }`, `{ country_id: 1 }`, `{ iso2: 1 }` | 5,308 | 5,826 | `id` *(shared — see §6)* |
| `CitiesTbl` | `id` | `{ country_code: 1, state_code: 1, flag: 1, name: 1 }`, `{ state_id: 1 }`, `{ country_id: 1 }` | 154,223 | 162,138 | `id` (`162138`) |

### 3.2 `Modules` Database (8 Collections + `counters`)
| Collection (`Modules.*`) | PK (`uq_*`) | Secondary Indexes | Rows | Max PK | Counter Key |
| --- | --- | --- | ---: | ---: | --- |
| `AttachmentSlotConfigTbl` | `SlotKey` (string) | — | 8 | — | — |
| `ModuleTbl` | `ModuleUID` | `{ Name: 1 }` (unique), `{ IsActive: 1, IsDeleted: 1, Sorting: 1 }`, `{ ParentModuleUID: 1 }` | 74 | 121 | `ModuleUID` |
| `SectorMainMenusTbl` | `SectorMainMenuUID` | `{ SectorUID: 1, IsActive: 1, IsDeleted: 1, Sorting: 1 }` | 15 | 15 | `SectorMainMenuUID` |
| `SectorSubMenusTbl` | `SectorSubMenuUID` | `{ SectorUID: 1, SectorMainMenuUID: 1, Sorting: 1 }` | 47 | 47 | `SectorSubMenuUID` |
| `MainMenusTbl` | `MainMenuUID` | `{ OrgUID: 1, IsActive: 1, IsDeleted: 1, Sorting: 1 }` | 88 | 5,666 | `MainMenuUID` |
| `SubMenusTbl` | `SubMenuUID` | `{ OrgUID: 1, MainMenuUID: 1, Sorting: 1 }`, `{ ModuleUID: 1 }` | 262 | 9,029 | `SubMenuUID` |
| `SectorModuleActionsTbl` | `OrgModuleActionUID` | `{ OrgUID: 1, ModuleUID: 1, ActionCode: 1 }` (unique) | 388 | 3,395 | `OrgModuleActionUID` |
| `SectorTabsTbl` | `SectorTabUID` | `{ OrgUID: 1, ModuleUID: 1 }` (unique) | 76 | 559 | `SectorTabUID` |

### 3.3 `Organisation` Database — Reference Tables (4 Collections + `counters`)
*(Remaining 8 `Organisation.*` tables migrate in Phase 2.)*
| Collection (`Organisation.*`) | PK (`uq_*`) | Secondary Indexes | Rows | Max PK | Counter Key |
| --- | --- | --- | ---: | ---: | --- |
| `BranchTypesTbl` | `BranchTypeUID` | `{ Code: 1 }` (unique), `{ IsActive: 1, IsDeleted: 1, SortOrder: 1 }` | 30 | 30 | `BranchTypeUID` |
| `OrgBusinessRegTypeTbl` | `OrgBusRegTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 8 | 8 | `OrgBusRegTypeUID` |
| `OrgBusinessTypeTbl` | `OrgBussTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 13 | 13 | `OrgBussTypeUID` |
| `OrgIndustryTypeTbl` | `OrgIndTypeUID` | `{ IsActive: 1, IsDeleted: 1 }` | 58 | 58 | `OrgIndTypeUID` |

---

## 4. `GlobalDataRepository` Methods & Use Cases

Source: [`src/modules/global-data/global-data.repository.ts`](../../src/modules/global-data/global-data.repository.ts) (globally injectable via [`GlobalDataModule`](../../src/modules/global-data/global-data.module.ts)). All methods return documents with exact PascalCase field names and strip MongoDB's internal `_id`.

| Group | Methods | Options / Filters | Use Case |
| --- | --- | --- | --- |
| Global dropdowns | `getDiscountTypes()`, `getGroupTypes(module?)`, `getPaymentTypes()`, `getPrimaryUnits()`, `getProductTaxes()`, `getProductTypes()`, `getSalutations()`, `getStorageTypes()`, `getTaxDetails()`, `getTdsSections()` | Active & non-deleted, sorted by `Sorting` / `SortOrder` | Product, customer, vendor, transaction & settings dropdowns |
| Timezones | `getTimezones(countryCode?)`, `getTimezoneByUid(timezoneUID)` | Optional ISO filter | Org/user timezone selection & session build |
| Geo lookups | `getRegions()`, `getSubRegions(regionId?)`, `getCountries(proj?)`, `getStates(countryISO2, proj?)`, `getCitiesOfCountry(countryISO2, proj?)`, `getCitiesOfState(countryISO2, stateISO2, proj?)` | Default lightweight projections omit `translations` over wire while keeping 100% of columns stored | Address forms (Organisation, Branches, Customers, Vendors) |
| Modules registry | `getModules(onlyActive?)`, `getAttachmentSlotConfigs()`, `getSectorMainMenus(sectorUID)`, `getSectorSubMenus(sectorUID, mainUid?)`, `getMainMenus(orgUID, onlyActive?)`, `getSubMenus(orgUID, mainUid?, onlyActive?)`, `getOrgModuleActions(orgUID, moduleUID?)`, `getOrgModuleTabs(orgUID, onlyActive?)` | Filter by org / sector / active flag | Sidebar menus, global caches, role permissions, signup cloning |
| Org/Branch types | `getBranchTypes()`, `getOrgBusinessRegTypes()`, `getOrgBusinessTypes()`, `getOrgIndustryTypes()` | Active & non-deleted | Organisation & Branch forms |

---

## 5. Live Verification & Atlas Storage Stats (2026-12-30)

- **28 / 28 collections**: `MATCH` (exact row count), `nullPK=0`, **`sample=EXACT`** (every field & native BSON type matched MySQL source row).
- **`Global.CitiesTbl`**: 154,223 / 154,223 rows migrated in ~6m 41s (zero errors, 100% of columns including `translations`).
- **TypeScript check**: `tsc --noEmit` exited with code `0`.

### Atlas `dbStats`
| Database | Collections (incl. `counters`) | Raw BSON (`dataSize`) | Compressed Disk (`storageSize`) | Indexes (`indexSize`) | Total Disk + Index |
| --- | ---: | ---: | ---: | ---: | ---: |
| `Global` | 17 | `153.40 MB` | `52.54 MB` | `32.87 MB` | **`85.41 MB`** |
| `Modules` | 9 | `0.24 MB` | `0.22 MB` | `0.59 MB` | **`0.81 MB`** |
| `Organisation` | 5 | `0.02 MB` | `0.10 MB` | `0.27 MB` | **`0.37 MB`** |

> Atlas M0 free tier limit is `512 MB`, so Phase 1 uses ~**16.9%** of total storage.

---

## 6. Notes & Known Improvement for Phase 2+
- **Shared `id` counter in `Global.counters`**: Five geo tables (`RegionsTbl`, `SubRegionsTbl`, `CountriesTbl`, `StatesTbl`, `CitiesTbl`) all use `id` as their PK column name, so `Global.counters` stored a single `id` key set to `162138` (from `CitiesTbl`). No collisions occur (all geo tables are read-only reference data), and for future tables with generic PK names like `id` we should switch counter keys to `<TableName>:<pkColumn>` in `mirrorTable()`.
- **Idempotency**: Re-running `tools/migrate/phase1-global-modules.ts` updates existing docs in place via unique PK upsert without duplicating rows or decreasing counters.

---

## 7. CLI Commands & Test Checklist

```bash
# Dry-run any table or full phase
npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --dry-run
npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --db=Global --table=TaxDetailsTbl --dry-run

# Live migration / re-sync (idempotent)
npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts

# Verify counts only
npx ts-node --transpile-only tools/migrate/phase1-global-modules.ts --verify-only

# Full field-by-field parity + counters + Atlas dbStats check
npx ts-node --transpile-only tools/verify/phase1-global-modules.ts
```

- [x] Dropped old irrelevant `r2k_enterprises` database from Atlas.
- [x] Removed old merged Phase 0/1 files (`src/modules/lookups/`, old docs & scripts).
- [x] Rebuilt Phase 0 for multi-DB exact 1:1 mirror mode.
- [x] Migrated all 28 Phase 1 tables with exact DB/collection/PascalCase field names & Option B (`translations` included).
- [x] Verified 28/28 counts, `nullPK=0`, and field-by-field sample parity.
- [x] Captured real Atlas `dbStats` storage numbers.
- [x] `tsc --noEmit` passes cleanly.
- [ ] Spot-check collections in MongoDB Compass / Atlas UI (`Global`, `Modules`, `Organisation`).
