import { Injectable } from "@nestjs/common";
import { MONGO_DB } from "../../core/mongo/mongo-databases";
import { MongoDbService } from "../../core/mongo/mongo-db.service";

export type MongoRow = Record<string, unknown>;

/**
 * MongoDB repository mirroring `Global.*` (16 collections), `Modules.*` (8 collections),
 * and `Organisation.*TypeTbl` (4 reference collections) 1:1 with exact MySQL table & PascalCase field names.
 */
@Injectable()
export class GlobalDataRepository {
  constructor(private readonly mongo: MongoDbService) {}

  // ── Generic table reader (exact DB & table name) ────────────────────────────
  private findActive(
    dbName: typeof MONGO_DB.Global | typeof MONGO_DB.Modules | typeof MONGO_DB.Organisation,
    collectionName: string,
    extraFilter: MongoRow = {},
    sort: Record<string, 1 | -1> = { Sorting: 1 }
  ) {
    return this.mongo
      .collection(dbName, collectionName)
      .find({ IsActive: true, IsDeleted: false, ...extraFilter }, { projection: { _id: 0 } })
      .sort(sort)
      .toArray();
  }

  // ── Global lookups ──────────────────────────────────────────────────────────
  getDiscountTypes() {
    return this.findActive(MONGO_DB.Global, "DiscountTypeTbl");
  }

  getGroupTypes(module?: "customers" | "vendors") {
    const filter: MongoRow = { IsActive: true };
    if (module) filter.Module = module;
    return this.mongo
      .collection(MONGO_DB.Global, "GroupTypesTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ SortOrder: 1, TypeUID: 1 })
      .toArray();
  }

  getPaymentTypes() {
    return this.findActive(MONGO_DB.Global, "PaymentTypesTbl", {}, { PaymentTypeUID: 1 });
  }

  getPrimaryUnits() {
    return this.findActive(MONGO_DB.Global, "PrimaryUnitTbl");
  }

  getProductTaxes() {
    return this.findActive(MONGO_DB.Global, "ProductTaxTbl");
  }

  getProductTypes() {
    return this.findActive(MONGO_DB.Global, "ProductTypeTbl");
  }

  getSalutations() {
    return this.findActive(MONGO_DB.Global, "SalutationTbl", {}, { Sorting: 1, SalutationUID: 1 });
  }

  getStorageTypes() {
    return this.findActive(MONGO_DB.Global, "StorageTypeTbl");
  }

  getTaxDetails() {
    return this.findActive(MONGO_DB.Global, "TaxDetailsTbl", {}, { Sorting: 1, Percentage: 1 });
  }

  getTdsSections() {
    return this.mongo
      .collection(MONGO_DB.Global, "TdsSectionTbl")
      .find({ IsActive: true }, { projection: { _id: 0 } })
      .sort({ SortOrder: 1, TdsSectionUID: 1 })
      .toArray();
  }

  getTimezones(countryCode?: string) {
    const filter: MongoRow = {};
    if (countryCode) filter.CountryCode = countryCode.trim().toUpperCase();
    return this.mongo
      .collection(MONGO_DB.Global, "TimezoneTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ CountryName: 1, Timezone: 1 })
      .toArray();
  }

  getTimezoneByUid(timezoneUID: number) {
    return this.mongo
      .collection(MONGO_DB.Global, "TimezoneTbl")
      .findOne({ TimezoneUID: timezoneUID }, { projection: { _id: 0 } });
  }

  // ── Global geo lookups (100% column mirror incl. translations) ─────────────
  getRegions() {
    return this.mongo
      .collection(MONGO_DB.Global, "RegionsTbl")
      .find({ flag: true }, { projection: { _id: 0 } })
      .sort({ name: 1 })
      .toArray();
  }

  getSubRegions(regionId?: number) {
    const filter: MongoRow = { flag: true };
    if (regionId !== undefined) filter.region_id = regionId;
    return this.mongo
      .collection(MONGO_DB.Global, "SubRegionsTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ name: 1 })
      .toArray();
  }

  getCountries(projection: Record<string, 0 | 1> = { _id: 0, id: 1, name: 1, iso2: 1, phonecode: 1, emoji: 1 }) {
    return this.mongo
      .collection(MONGO_DB.Global, "CountriesTbl")
      .find({ flag: true }, { projection })
      .sort({ name: 1 })
      .toArray();
  }

  getStates(countryISO2: string, projection: Record<string, 0 | 1> = { _id: 0, id: 1, name: 1, iso2: 1 }) {
    return this.mongo
      .collection(MONGO_DB.Global, "StatesTbl")
      .find({ country_code: countryISO2.trim().toUpperCase(), flag: true }, { projection })
      .sort({ name: 1 })
      .toArray();
  }

  getCitiesOfCountry(
    countryISO2: string,
    projection: Record<string, 0 | 1> = { _id: 0, id: 1, name: 1, state_code: 1 }
  ) {
    return this.mongo
      .collection(MONGO_DB.Global, "CitiesTbl")
      .find({ country_code: countryISO2.trim().toUpperCase(), flag: true }, { projection })
      .sort({ name: 1 })
      .toArray();
  }

  getCitiesOfState(
    countryISO2: string,
    stateISO2: string,
    projection: Record<string, 0 | 1> = { _id: 0, id: 1, name: 1 }
  ) {
    return this.mongo
      .collection(MONGO_DB.Global, "CitiesTbl")
      .find(
        { country_code: countryISO2.trim().toUpperCase(), state_code: stateISO2.trim().toUpperCase(), flag: true },
        { projection }
      )
      .sort({ name: 1 })
      .toArray();
  }

  // ── Modules registry ────────────────────────────────────────────────────────
  getModules(onlyActive = true) {
    const filter: MongoRow = { IsDeleted: false };
    if (onlyActive) filter.IsActive = true;
    return this.mongo
      .collection(MONGO_DB.Modules, "ModuleTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ Sorting: 1, ModuleUID: 1 })
      .toArray();
  }

  getAttachmentSlotConfigs() {
    return this.mongo
      .collection(MONGO_DB.Modules, "AttachmentSlotConfigTbl")
      .find({}, { projection: { _id: 0 } })
      .sort({ SlotKey: 1 })
      .toArray();
  }

  getSectorMainMenus(sectorUID: number) {
    return this.findActive(MONGO_DB.Modules, "SectorMainMenusTbl", { SectorUID: sectorUID }, { Sorting: 1 });
  }

  getSectorSubMenus(sectorUID: number, sectorMainMenuUID?: number) {
    const filter: MongoRow = { SectorUID: sectorUID };
    if (sectorMainMenuUID !== undefined) filter.SectorMainMenuUID = sectorMainMenuUID;
    return this.findActive(MONGO_DB.Modules, "SectorSubMenusTbl", filter, { Sorting: 1 });
  }

  getMainMenus(orgUID: number, onlyActive = true) {
    const filter: MongoRow = { OrgUID: orgUID, IsDeleted: false };
    if (onlyActive) filter.IsActive = true;
    return this.mongo
      .collection(MONGO_DB.Modules, "MainMenusTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ Sorting: 1, MainMenuUID: 1 })
      .toArray();
  }

  getSubMenus(orgUID: number, mainMenuUID?: number, onlyActive = true) {
    const filter: MongoRow = { OrgUID: orgUID, IsDeleted: false };
    if (mainMenuUID !== undefined) filter.MainMenuUID = mainMenuUID;
    if (onlyActive) filter.IsActive = true;
    return this.mongo
      .collection(MONGO_DB.Modules, "SubMenusTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ Sorting: 1, SubMenuUID: 1 })
      .toArray();
  }

  getOrgModuleActions(orgUID: number, moduleUID?: number) {
    const filter: MongoRow = { OrgUID: orgUID };
    if (moduleUID !== undefined) filter.ModuleUID = moduleUID;
    return this.mongo
      .collection(MONGO_DB.Modules, "SectorModuleActionsTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ ModuleUID: 1, Sorting: 1 })
      .toArray();
  }

  getOrgModuleTabs(orgUID: number, onlyActive = true) {
    const filter: MongoRow = { OrgUID: orgUID, IsDeleted: false };
    if (onlyActive) filter.IsActive = true;
    return this.mongo
      .collection(MONGO_DB.Modules, "SectorTabsTbl")
      .find(filter, { projection: { _id: 0 } })
      .sort({ ModuleUID: 1 })
      .toArray();
  }

  // ── Organisation reference types ────────────────────────────────────────────
  getBranchTypes() {
    return this.findActive(MONGO_DB.Organisation, "BranchTypesTbl", {}, { SortOrder: 1, BranchTypeUID: 1 });
  }

  getOrgBusinessRegTypes() {
    return this.findActive(MONGO_DB.Organisation, "OrgBusinessRegTypeTbl", {}, { OrgBusRegTypeUID: 1 });
  }

  getOrgBusinessTypes() {
    return this.findActive(MONGO_DB.Organisation, "OrgBusinessTypeTbl", {}, { OrgBussTypeUID: 1 });
  }

  getOrgIndustryTypes() {
    return this.findActive(MONGO_DB.Organisation, "OrgIndustryTypeTbl", {}, { OrgIndTypeUID: 1 });
  }
}
