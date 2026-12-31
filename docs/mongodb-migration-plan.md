# MySQL → MongoDB Atlas Migration Plan (`r2k-enterprises-services`)

## 1. Strategic Decisions (1:1 Mirror Architecture)
| Area | Decision |
| --- | --- |
| CI3 (`rishika2kenterprises`) | Remove all direct DB connections; CI3 calls NestJS APIs exclusively. |
| Database Host | **MongoDB Atlas** (replica set — supports cross-database ACID transactions). |
| Driver / ODM | **Mongoose** (`@nestjs/mongoose` + `mongoose`) using ONE pooled connection + `useDb(name, { useCache: true })`. |
| Database & Collection Names | **Exact 1:1 mirror** of all 16 MySQL databases & 182 tables (excluding `sys`, `test`). |
| Field Names | **Exact MySQL PascalCase / original column names** so JSON responses match existing APIs 1:1. |
| Stored Value Types | **Native MongoDB BSON types**: `boolean` (`BIT(1)` / `TINYINT(1)`), `number` (`INT` / `DECIMAL` / `DOUBLE` / `BIGINT`), `Date` (`DATETIME` / `TIMESTAMP` / `DATE`), `object/array` (`JSON`), `string` (`VARCHAR` / `CHAR` / `TEXT` / `ENUM`). |
| Numeric IDs & Joins | Auto-increment numeric PKs preserved via per-DB **`<DatabaseName>.counters`** collections, enabling clean cross-table references and `$lookup` joins. |
| Bugs & Security | Fix pre-existing bugs and authorization gaps per module during migration and document every fix. |
| Geo Tables (`Global`) | **Option B**: Mirror **100% of columns** including `translations` across `RegionsTbl`, `SubRegionsTbl`, `CountriesTbl`, `StatesTbl`, `CitiesTbl`. |
| MySQL Removal | Keep MySQL code intact until **every** module is migrated, data-migrated, and tested by both developer and agent. |

## 2. Target Architecture

```mermaid
flowchart LR
  CI3["CI3 ERP Web App (no direct DB)"] -->|HTTP + JWT| NEST["r2k-enterprises-services (NestJS 11)"]
  APP["R2K Warehouse App"] -->|HTTP + Bearer JWT| NEST
  SHOP["E-Commerce Frontend"] -->|HTTP + Shop JWT| NEST

  NEST --> MONGO["MongoDB Atlas — 16 Mirrored DBs (182 Collections + counters)"]
  NEST --> REDIS["Upstash Redis (Sessions & Caches)"]
  NEST --> R2["Cloudflare R2 / S3"]
  NEST -.->|"Legacy until final cleanup"| MYSQL["TiDB Cloud MySQL"]
```

## 3. All 16 Mirrored Databases (182 Tables Total)
| Database | Tables | MySQL Size | Target Phase |
| --- | ---: | ---: | --- |
| `Global` | 16 | 14.98 MB | Phase 1 (done) |
| `Modules` | 8 | 0.10 MB | Phase 1 (done) |
| `Organisation` | 12 | 0.02 MB | Phase 1 (4 type tables, done) + Phase 2 (8 tables, done) |
| `UserRole` | 5 | 0.25 MB | Phase 3 |
| `Users` | 17 | 0.05 MB | Phase 4 |
| `Settings` | 15 | 0.03 MB | Phase 5 |
| `Customers` | 10 | 0.04 MB | Phase 6 |
| `Vendors` | 7 | 0.00 MB | Phase 6 |
| `Products` | 24 | 0.13 MB | Phase 6 |
| `Transaction` | 33 | 0.55 MB | Phase 7 |
| `Accounting` | 16 | 0.40 MB | Phase 7 |
| `Billing` | 10 | 0.11 MB | Phase 8 |
| `Security` | 6 | 0.27 MB | Phase 8 |
| `Drive` | 1 | 0.00 MB | Phase 8 |
| `Task` | 1 | 0.00 MB | Phase 8 |
| `WebsiteVisitors` | 1 | 0.00 MB | Phase 8 |
| **TOTAL** | **182** | **16.93 MB** | Atlas M0 limit: 500 collections / 512 MB |

## 4. Shared Phase 0 Foundation
- [`src/core/mongo/mongo-databases.ts`](../src/core/mongo/mongo-databases.ts) — Typed `MONGO_DB` enum for all 16 database names.
- [`src/core/mongo/mongo.module.ts`](../src/core/mongo/mongo.module.ts) — Global single-pool Mongoose connection (`MONGODB_URI`, `MONGO_POOL_MAX`).
- [`src/core/mongo/mongo-db.service.ts`](../src/core/mongo/mongo-db.service.ts) — `db()`, `collection()`, `nextId()`, `nextIdBatch()`, `syncCounter()`, `currentCounter()`, `withTransaction()`.
- [`tools/migrate/_lib/migrate-helper.ts`](../tools/migrate/_lib/migrate-helper.ts) — Schema-aware generic `mirrorTable()` engine with keyset batching, PK index creation, counter sync, native BSON conversion, and verification reporting.

## 5. Mandatory Per-Module Deliverables
1. **MongoDB layer**: Typed interfaces / schemas + repository using `MongoDbService` with exact DB/collection/PascalCase field names (plus documented bug/security fixes).
2. **Idempotent migration script**: `tools/migrate/<phase>.ts` supporting `--dry-run`, live batched upsert, `--verify-only`, `--db=`, and `--table=`.
3. **Read-back verification script**: `tools/verify/<phase>.ts` comparing real MongoDB documents **field-by-field against MySQL source rows**, checking null PKs, indexes, counters, and Atlas `dbStats` storage usage.
4. **Full documentation**: `docs/modules/<phase>.md` with Mermaid diagrams, exact MySQL → MongoDB field mapping for every table, repository options/use cases, edge cases, live verification output, and test checklist.
