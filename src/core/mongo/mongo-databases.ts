/**
 * Exact 1:1 mirror of MySQL database names on MongoDB Atlas.
 * System databases (`sys`, `test`) are intentionally excluded.
 */
export const MONGO_DB = {
  Accounting: "Accounting",
  Billing: "Billing",
  Customers: "Customers",
  Drive: "Drive",
  Global: "Global",
  Modules: "Modules",
  Organisation: "Organisation",
  Products: "Products",
  Security: "Security",
  Settings: "Settings",
  Task: "Task",
  Transaction: "Transaction",
  UserRole: "UserRole",
  Users: "Users",
  Vendors: "Vendors",
  WebsiteVisitors: "WebsiteVisitors",
} as const;

export type MongoDbName = (typeof MONGO_DB)[keyof typeof MONGO_DB];
export const ALL_MONGO_DBS: MongoDbName[] = Object.values(MONGO_DB);
