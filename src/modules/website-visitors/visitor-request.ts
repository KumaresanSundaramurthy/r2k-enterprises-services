import { Request } from "express";

const BOT_RE =
  /bot|crawler|spider|crawl|slurp|bingpreview|duckduckbot|baiduspider|yandexbot|sogou|exabot|facebot|facebookexternalhit|twitterbot|linkedinbot|whatsapp|telegrambot|applebot|semrush|ahrefs|mj12bot|petalbot|gptbot|claudebot|bytespider|headlesschrome|phantomjs|curl\/|wget\//i;

const RAW_HEADER_NAMES = [
  "user-agent",
  "accept-language",
  "referer",
  "origin",
  "host",
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ipcity",
  "cf-region",
  "cf-region-code",
  "cf-postal-code",
  "cf-timezone",
  "cf-ipcontinent",
  "x-vercel-ip-country",
  "x-vercel-ip-country-region",
  "x-vercel-ip-city",
  "x-vercel-ip-postal-code",
  "x-vercel-ip-timezone",
  "x-vercel-ip-latitude",
  "x-vercel-ip-longitude",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "dnt",
  "connection",
];

export interface ParsedUserAgent {
  browser: string | null;
  browserVersion: string | null;
  os: string | null;
  osVersion: string | null;
  deviceType: string | null;
  deviceBrand: string | null;
  deviceModel: string | null;
  isBot: boolean;
}

export interface RequestGeo {
  country: string | null;
  region: string | null;
  city: string | null;
  postalCode: string | null;
  latitude: string | null;
  longitude: string | null;
  timezone: string | null;
}

export function headerValue(req: Request, name: string): string | null {
  const raw = req.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function decodeHeader(value: string | null): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function getClientIp(req: Request): string | null {
  const forwarded = headerValue(req, "x-forwarded-for");
  const raw = forwarded?.split(",")[0]?.trim() || req.ip || req.socket?.remoteAddress || null;
  if (!raw) return null;
  return raw.replace(/^::ffff:/i, "").slice(0, 45);
}

export function extractGeo(req: Request): RequestGeo {
  const first = (...names: string[]): string | null => {
    for (const name of names) {
      const value = headerValue(req, name);
      if (value) return value;
    }
    return null;
  };
  return {
    country: first("x-vercel-ip-country", "cf-ipcountry"),
    region: first("x-vercel-ip-country-region", "cf-region", "cf-region-code"),
    city: decodeHeader(first("x-vercel-ip-city", "cf-ipcity", "cf-city")),
    postalCode: first("x-vercel-ip-postal-code", "cf-postal-code"),
    latitude: first("x-vercel-ip-latitude"),
    longitude: first("x-vercel-ip-longitude"),
    timezone: first("x-vercel-ip-timezone", "cf-timezone"),
  };
}

export function collectRawHeaders(req: Request): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {};
  for (const name of RAW_HEADER_NAMES) {
    const value = req.headers[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

function matchVersion(ua: string, pattern: RegExp): string | null {
  const match = pattern.exec(ua);
  return match?.[1] ? match[1].replace(/_/g, ".") : null;
}

function detectBrowser(ua: string): { browser: string | null; browserVersion: string | null } {
  const candidates: Array<[string, RegExp]> = [
    ["Edge", /Edg(?:e|A|iOS)?\/([\d.]+)/i],
    ["Opera", /(?:OPR|Opera)\/([\d.]+)/i],
    ["Samsung Internet", /SamsungBrowser\/([\d.]+)/i],
    ["Chrome", /(?:Chrome|CriOS|Chromium)\/([\d.]+)/i],
    ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/i],
    ["Safari", /Version\/([\d.]+).*Safari\//i],
    ["Internet Explorer", /(?:MSIE |rv:)([\d.]+)/i],
    ["curl", /curl\/([\d.]+)/i],
    ["Wget", /Wget\/([\d.]+)/i],
    ["Postman", /PostmanRuntime\/([\d.]+)/i],
  ];
  for (const [browser, pattern] of candidates) {
    const version = matchVersion(ua, pattern);
    if (version) return { browser, browserVersion: version };
  }
  if (/\bSafari\//i.test(ua)) return { browser: "Safari", browserVersion: null };
  return { browser: null, browserVersion: null };
}

function detectOs(ua: string): { os: string | null; osVersion: string | null } {
  if (/Windows NT 10\.0/i.test(ua)) return { os: "Windows", osVersion: "10/11" };
  if (/Windows NT 6\.3/i.test(ua)) return { os: "Windows", osVersion: "8.1" };
  if (/Windows NT 6\.2/i.test(ua)) return { os: "Windows", osVersion: "8" };
  if (/Windows NT 6\.1/i.test(ua)) return { os: "Windows", osVersion: "7" };
  if (/Windows Phone/i.test(ua)) return { os: "Windows Phone", osVersion: matchVersion(ua, /Windows Phone(?: OS)? ([\d.]+)/i) };
  if (/Android/i.test(ua)) return { os: "Android", osVersion: matchVersion(ua, /Android[ /]([\d.]+)/i) };
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return { os: "iOS", osVersion: matchVersion(ua, /(?:iPhone )?OS ([\d_]+) like Mac OS X/i) };
  }
  if (/CrOS/i.test(ua)) return { os: "ChromeOS", osVersion: matchVersion(ua, /CrOS \w+ ([\d.]+)/i) };
  if (/Mac OS X/i.test(ua)) return { os: "macOS", osVersion: matchVersion(ua, /Mac OS X ([\d_]+)/i) };
  if (/Ubuntu/i.test(ua)) return { os: "Ubuntu", osVersion: matchVersion(ua, /Ubuntu[ /]?([\d.]+)?/i) };
  if (/Linux/i.test(ua)) return { os: "Linux", osVersion: null };
  return { os: null, osVersion: null };
}

function detectDevice(
  ua: string,
  isBot: boolean,
  os: string | null
): { deviceType: string | null; deviceBrand: string | null; deviceModel: string | null } {
  if (isBot) return { deviceType: "Bot", deviceBrand: null, deviceModel: null };
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    const brand = /iPad/i.test(ua) ? "Apple" : null;
    return { deviceType: "Tablet", deviceBrand: brand, deviceModel: /iPad/i.test(ua) ? "iPad" : null };
  }
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) {
    let brand: string | null = null;
    let model: string | null = null;
    if (/iPhone/i.test(ua)) {
      brand = "Apple";
      model = "iPhone";
    } else if (/iPod/i.test(ua)) {
      brand = "Apple";
      model = "iPod";
    } else {
      const androidModel = /Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/|\)|;)/i.exec(ua)?.[1]?.trim();
      if (androidModel) {
        model = androidModel.replace(/\s*wv$/i, "").trim();
        if (/^SM-/i.test(model)) brand = "Samsung";
        else if (/^(Pixel|Nexus)/i.test(model)) brand = "Google";
        else if (/^(Redmi|POCO|Mi\b|Xiaomi|M\d{4})/i.test(model)) brand = "Xiaomi";
        else if (/OnePlus/i.test(model)) brand = "OnePlus";
        else if (/Moto|motorola/i.test(model)) brand = "Motorola";
        else if (/vivo/i.test(model)) brand = "Vivo";
        else if (/OPPO/i.test(model)) brand = "OPPO";
        else if (/realme/i.test(model)) brand = "Realme";
        else if (/TECNO/i.test(model)) brand = "Tecno";
        else if (/Infinix/i.test(model)) brand = "Infinix";
        else if (/Nokia/i.test(model)) brand = "Nokia";
      }
    }
    return { deviceType: "Mobile", deviceBrand: brand, deviceModel: model };
  }
  let brand: string | null = null;
  if (os === "macOS" || /Macintosh/i.test(ua)) brand = "Apple";
  return { deviceType: "Desktop", deviceBrand: brand, deviceModel: null };
}

export function parseUserAgent(uaRaw: string | null | undefined): ParsedUserAgent {
  const ua = String(uaRaw || "");
  if (!ua) {
    return {
      browser: null,
      browserVersion: null,
      os: null,
      osVersion: null,
      deviceType: null,
      deviceBrand: null,
      deviceModel: null,
      isBot: false,
    };
  }
  const isBot = BOT_RE.test(ua);
  const browser = detectBrowser(ua);
  const os = detectOs(ua);
  const device = detectDevice(ua, isBot, os.os);
  return {
    ...browser,
    ...os,
    ...device,
    isBot,
  };
}
