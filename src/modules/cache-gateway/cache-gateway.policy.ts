// Which Redis commands and keys a browser may run through the cache gateway. Anything not listed is refused.

// Readable without signing in (login, signup and landing pages).
const PUBLIC_GLOBAL_KEYS = ["loc-countries", "loc-states", "loc-cities-by-state", "loc-timezone-all"];

const SIGNED_IN_GLOBAL_KEYS = [
  ...PUBLIC_GLOBAL_KEYS,
  "customer-group-types",
  "customer-types",
  "disc-type",
  "org-bus-reg-type",
  "org-bus-type",
  "org-ind-type",
  "payment-types",
  "primary-units",
  "prod-tax",
  "prod-type",
  "salutation",
  "tax-details",
  "tds-section",
];

// Suffixes of the caller's own org keys. User, role and session keys must never be added here.
const ORG_READ_KEYS = [
  "additional-charges",
  "brands",
  "categories",
  "cost-centers",
  "credit-settings",
  "customer-groups",
  "customers",
  "loc-cities-by-state",
  "loc-states",
  "org-bank-accounts",
  "price-lists",
  "products",
  "sizes",
  "vendor-group-types",
  "vendors",
];

const ORG_SET_KEYS = ["vendor-group-types"];
const ORG_DEL_KEYS = ["cost-centers"];

export const MAX_PIPELINE_COMMANDS = 500;

export type KeyBuilder = {
  orgKey(type: string, orgToken: string): string;
  globalKey(type: string): string;
};

export function isCommand(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 2 && value.every((part) => typeof part === "string");
}

// GET key | HGET key field | HGETALL key
function readKey(command: string[]): string | null {
  const name = command[0].toUpperCase();
  if ((name === "GET" || name === "HGETALL") && command.length === 2) return command[1];
  if (name === "HGET" && command.length === 3) return command[1];
  return null;
}

export function isPublicRead(command: string[], keys: KeyBuilder): boolean {
  const key = readKey(command);
  return key !== null && PUBLIC_GLOBAL_KEYS.some((type) => keys.globalKey(type) === key);
}

// orgToken comes from the server-side session, never from the request.
export function isAllowedForSession(command: string[], keys: KeyBuilder, orgToken: string): boolean {
  const isOwn = (types: string[], key: string) => !!orgToken && types.some((type) => keys.orgKey(type, orgToken) === key);

  const key = readKey(command);
  if (key !== null) {
    return SIGNED_IN_GLOBAL_KEYS.some((type) => keys.globalKey(type) === key) || isOwn(ORG_READ_KEYS, key);
  }

  const name = command[0].toUpperCase();
  if (name === "SET") {
    const withTtl = command.length === 5 && command[3].toUpperCase() === "EX";
    return (command.length === 3 || withTtl) && isOwn(ORG_SET_KEYS, command[1]);
  }
  if (name === "DEL") return command.slice(1).every((target) => isOwn(ORG_DEL_KEYS, target));
  return false;
}
