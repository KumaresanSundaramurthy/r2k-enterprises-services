import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { Request } from "express";
import { AuthTokenService } from "../../auth/services/auth-token.service";
import { MailService } from "../../common/mail/mail.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { nowDateTime, resolveCdnUrl } from "../../common/utils/php-compat";
import { TrackVisitDto } from "./dto/track-visit.dto";
import { resolveVisitorReportRange, VISITOR_REPORT_TIME_ZONE } from "./visitor-date";
import { visitorDailyReportEmail } from "./visitor-report.email";
import {
  collectRawHeaders,
  extractGeo,
  getClientIp,
  headerValue,
  parseUserAgent,
} from "./visitor-request";
import { WebsiteVisitorsRepository } from "./website-visitors.repository";

const REPORT_LOCK_SECONDS = 60 * 60 * 24 * 7;

export interface DailyReportResult {
  ok: boolean;
  sent: boolean;
  dryRun: boolean;
  alreadySent: boolean;
  date: string;
  dateLabel: string;
  timeZone: string;
  count: number;
  uniqueVisitors: number;
  newVisitors: number;
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  const str = String(value).replace(/\u0000/g, "").trim();
  if (!str) return null;
  return str.length > maxLength ? str.slice(0, maxLength) : str;
}

function cleanInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.trunc(num);
}

function cleanFlag(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (value === true || value === 1 || value === "1" || value === "true") return 1;
  return 0;
}

function clientDateTime(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return nowDateTime(date);
}

@Injectable()
export class WebsiteVisitorsService {
  private readonly logger = new Logger(WebsiteVisitorsService.name);

  constructor(
    private readonly repo: WebsiteVisitorsRepository,
    private readonly mail: MailService,
    private readonly authToken: AuthTokenService,
    private readonly upstash: UpstashService
  ) {}

  /** Uses the existing CI3 PUBLIC_SERVICE_TOKEN (a JWT signed with the shared JWT_KEY). */
  isReportTokenValid(token: string): boolean {
    return this.authToken.verifyPublicServiceToken((token || "").trim());
  }

  private async getReportEmail(): Promise<string> {
    const url = resolveCdnUrl("Global/billing_seller.json");
    if (!url) throw new ServiceUnavailableException("billing_seller.json CDN URL is not configured");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const seller = (await response.json()) as { email?: unknown };
      const email = String(seller.email || "").trim();
      if (!email) throw new Error("email is empty");
      return email;
    } catch (err) {
      throw new ServiceUnavailableException(`Unable to read email from billing_seller.json: ${(err as Error).message}`);
    }
  }

  private async acquireReportLock(date: string): Promise<"OK" | "EXISTS" | "ERROR"> {
    const key = this.upstash.envKey(this.upstash.globalKey(`visitor-report-${date}`));
    return this.upstash.setIfAbsent(key, "1", REPORT_LOCK_SECONDS);
  }

  private async releaseReportLock(date: string): Promise<void> {
    const key = this.upstash.envKey(this.upstash.globalKey(`visitor-report-${date}`));
    await this.upstash.del(key);
  }

  /**
   * Store one public website page visit with all available request + client metadata.
   */
  async trackVisit(dto: TrackVisitDto, req: Request): Promise<number> {
    const userAgent = headerValue(req, "user-agent");
    const ua = parseUserAgent(userAgent);
    const geo = extractGeo(req);

    const pageUrl = String(dto.pageUrl || "").trim();
    let parsedPageUrl: URL | null = null;
    try {
      parsedPageUrl = pageUrl ? new URL(pageUrl) : null;
    } catch {
      parsedPageUrl = null;
    }
    const query = parsedPageUrl?.searchParams ?? null;

    const pick = (value: unknown, param: string): string | null => {
      const direct = cleanText(value, 255);
      if (direct) return direct;
      return cleanText(query?.get(param), 255);
    };

    const referrer = cleanText(dto.referrer, 2048);
    let referrerDomain: string | null = null;
    if (referrer) {
      try {
        const refUrl = new URL(referrer);
        if (/^https?:$/i.test(refUrl.protocol)) referrerDomain = cleanText(refUrl.hostname, 255);
      } catch {
        referrerDomain = null;
      }
    }

    const language = cleanText(dto.language, 50) || cleanText(headerValue(req, "accept-language")?.split(",")[0], 50);
    const languages = cleanText(dto.languages, 255) || cleanText(headerValue(req, "accept-language"), 255);
    const pixelRatio = cleanText(dto.pixelRatio, 20);
    const deviceMemory = cleanText(dto.deviceMemory, 20);

    const row: Record<string, unknown> = {
      VisitorID: cleanText(dto.visitorId, 64),
      SessionID: cleanText(dto.sessionId, 64),
      IsNewVisitor: cleanFlag(dto.isNewVisitor) ?? 0,
      PageURL: cleanText(pageUrl, 2048),
      PagePath: cleanText(dto.pagePath || parsedPageUrl?.pathname, 512),
      PageTitle: cleanText(dto.pageTitle, 255),
      Referrer: referrer,
      ReferrerDomain: referrerDomain,
      UTM_Source: pick(dto.utmSource, "utm_source"),
      UTM_Medium: pick(dto.utmMedium, "utm_medium"),
      UTM_Campaign: pick(dto.utmCampaign, "utm_campaign"),
      UTM_Term: pick(dto.utmTerm, "utm_term"),
      UTM_Content: pick(dto.utmContent, "utm_content"),
      Gclid: pick(dto.gclid, "gclid"),
      Fbclid: pick(dto.fbclid, "fbclid"),
      IPAddress: cleanText(getClientIp(req), 45),
      UserAgent: cleanText(userAgent, 2000),
      Browser: cleanText(ua.browser, 100),
      BrowserVersion: cleanText(ua.browserVersion, 50),
      OS: cleanText(ua.os, 100),
      OSVersion: cleanText(ua.osVersion, 50),
      DeviceType: cleanText(ua.deviceType, 50),
      DeviceBrand: cleanText(ua.deviceBrand, 100),
      DeviceModel: cleanText(ua.deviceModel, 150),
      Country: cleanText(geo.country, 100),
      Region: cleanText(geo.region, 150),
      City: cleanText(geo.city, 150),
      PostalCode: cleanText(geo.postalCode, 30),
      Latitude: cleanText(geo.latitude, 32),
      Longitude: cleanText(geo.longitude, 32),
      Timezone: cleanText(dto.timezone || geo.timezone, 100),
      TimezoneOffset: cleanInt(dto.timezoneOffset),
      Language: language,
      Languages: languages,
      ScreenWidth: cleanInt(dto.screenWidth),
      ScreenHeight: cleanInt(dto.screenHeight),
      ViewportWidth: cleanInt(dto.viewportWidth),
      ViewportHeight: cleanInt(dto.viewportHeight),
      PixelRatio: pixelRatio,
      ColorScheme: cleanText(dto.colorScheme, 20),
      Platform: cleanText(dto.platform, 100),
      HardwareConcurrency: cleanInt(dto.hardwareConcurrency),
      DeviceMemory: deviceMemory,
      ConnectionType: cleanText(dto.connectionType, 50),
      TouchSupport: cleanFlag(dto.touchSupport),
      IsBot: ua.isBot ? 1 : 0,
      ClientTimestamp: clientDateTime(dto.clientTimestamp),
      RawJson: JSON.stringify({
        headers: collectRawHeaders(req),
        clientExtra: dto.extra ?? null,
      }),
      CreatedOn: nowDateTime(),
    };

    return this.repo.insertVisit(row);
  }

  /**
   * Query one yesterday/today IST day's visits and email them. Skips sending when there are no visits.
   */
  async sendDailyReport(dateParam?: string, dryRun = false): Promise<DailyReportResult> {
    const range = resolveVisitorReportRange(dateParam);
    const rows = await this.repo.listVisitsBetween(nowDateTime(range.start), nowDateTime(range.end));

    const uniqueVisitors = new Set(
      rows.map((row) => {
        const visitorId = row.VisitorID ? String(row.VisitorID) : "";
        const ip = row.IPAddress ? String(row.IPAddress) : "";
        return visitorId || ip || String(row.VisitUID ?? "");
      })
    ).size;
    const newVisitors = rows.filter((row) => String(row.IsNewVisitor ?? "") === "1").length;

    const base: DailyReportResult = {
      ok: true,
      sent: false,
      dryRun,
      alreadySent: false,
      date: range.ymd,
      dateLabel: range.dateLabel,
      timeZone: VISITOR_REPORT_TIME_ZONE,
      count: rows.length,
      uniqueVisitors,
      newVisitors,
    };

    if (!rows.length) {
      this.logger.log(`Visitor report ${range.ymd}: no visits, email skipped`);
      return base;
    }

    if (dryRun) {
      this.logger.log(`Visitor report ${range.ymd}: dry run, ${rows.length} visits`);
      return base;
    }

    const to = await this.getReportEmail();
    const lock = await this.acquireReportLock(range.ymd);
    if (lock === "EXISTS") {
      this.logger.log(`Visitor report ${range.ymd}: email already sent`);
      return { ...base, alreadySent: true };
    }
    if (lock === "ERROR") {
      throw new ServiceUnavailableException("Visitor report lock is unavailable; the report was not sent");
    }

    const email = visitorDailyReportEmail(rows, range);
    try {
      await this.mail.send(to, "Rishika 2K Enterprises", email.subject, email.html, {
        attachments: [
          {
            filename: email.csvFilename,
            content: email.csvContent,
            contentType: "text/csv; charset=utf-8",
          },
        ],
      });
    } catch (err) {
      await this.releaseReportLock(range.ymd);
      throw err;
    }
    this.logger.log(`Visitor report ${range.ymd}: sent ${rows.length} visits to ${to}`);
    return { ...base, sent: true };
  }
}
