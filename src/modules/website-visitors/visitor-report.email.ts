import { EmailContent } from "../../auth/emails/auth-emails";
import { escapeHtml, parseDateTime, phpDate } from "../../common/utils/php-compat";
import { VisitorRow } from "./website-visitors.repository";
import { VisitorReportRange } from "./visitor-date";

export interface VisitorReportEmail extends EmailContent {
  csvFilename: string;
  csvContent: string;
}

const CSV_COLUMNS = [
  "VisitUID",
  "CreatedOn",
  "VisitorID",
  "SessionID",
  "IsNewVisitor",
  "IPAddress",
  "Country",
  "Region",
  "City",
  "PostalCode",
  "Latitude",
  "Longitude",
  "Timezone",
  "TimezoneOffset",
  "PageURL",
  "PagePath",
  "PageTitle",
  "Referrer",
  "ReferrerDomain",
  "UTM_Source",
  "UTM_Medium",
  "UTM_Campaign",
  "UTM_Term",
  "UTM_Content",
  "Gclid",
  "Fbclid",
  "Browser",
  "BrowserVersion",
  "OS",
  "OSVersion",
  "DeviceType",
  "DeviceBrand",
  "DeviceModel",
  "Language",
  "Languages",
  "ScreenWidth",
  "ScreenHeight",
  "ViewportWidth",
  "ViewportHeight",
  "PixelRatio",
  "ColorScheme",
  "Platform",
  "HardwareConcurrency",
  "DeviceMemory",
  "ConnectionType",
  "TouchSupport",
  "IsBot",
  "ClientTimestamp",
  "RawJson",
];

function text(row: VisitorRow, key: string): string {
  const value = row[key];
  return value === null || value === undefined ? "" : String(value);
}

function flag(row: VisitorRow, key: string): boolean {
  const value = text(row, key).trim().toLowerCase();
  return value === "1" || value === "true";
}

function joinNonEmpty(values: string[], separator = ", "): string {
  return values.map((value) => value.trim()).filter(Boolean).join(separator);
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

function buildCsv(rows: VisitorRow[]): string {
  const lines = [CSV_COLUMNS.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function linkHtml(url: string, label?: string): string {
  const safeUrl = escapeHtml(url);
  const safeLabel = escapeHtml(label || url);
  if (/^https?:\/\//i.test(url)) {
    return `<a href="${safeUrl}" target="_blank" rel="noopener" style="color:#2563eb;text-decoration:none;word-break:break-all;">${safeLabel}</a>`;
  }
  return `<span style="word-break:break-all;">${safeLabel}</span>`;
}

function detailLine(label: string, value: string): string {
  if (!value) return "";
  return `<div style="margin:0 0 3px;font-size:11px;line-height:1.45;color:#475569;"><span style="color:#94a3b8;font-weight:600;">${escapeHtml(label)}:</span> ${escapeHtml(value)}</div>`;
}

function renderVisitRow(row: VisitorRow, index: number, timeZone: string): string {
  const created = parseDateTime(text(row, "CreatedOn"));
  const time = created ? phpDate("d M Y, h:i:s A", created, timeZone) : text(row, "CreatedOn");
  const newBadge = flag(row, "IsNewVisitor")
    ? '<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#dcfce7;color:#166534;font-size:10px;font-weight:700;">NEW</span>'
    : '<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#e2e8f0;color:#475569;font-size:10px;font-weight:700;">RETURNING</span>';
  const botBadge = flag(row, "IsBot")
    ? ' <span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:10px;font-weight:700;">BOT</span>'
    : "";

  const location = joinNonEmpty([
    text(row, "City"),
    text(row, "Region"),
    text(row, "Country"),
  ]);
  const coordinates = joinNonEmpty([text(row, "Latitude"), text(row, "Longitude")], ", ");

  const device = [
    joinNonEmpty([text(row, "DeviceBrand"), text(row, "DeviceModel")], " "),
    text(row, "DeviceType"),
  ].filter(Boolean);

  const browser = joinNonEmpty([text(row, "Browser"), text(row, "BrowserVersion")], " ");
  const os = joinNonEmpty([text(row, "OS"), text(row, "OSVersion")], " ");

  const sourceParts = [
    text(row, "UTM_Source") && `source=${text(row, "UTM_Source")}`,
    text(row, "UTM_Medium") && `medium=${text(row, "UTM_Medium")}`,
    text(row, "UTM_Campaign") && `campaign=${text(row, "UTM_Campaign")}`,
    text(row, "UTM_Term") && `term=${text(row, "UTM_Term")}`,
    text(row, "UTM_Content") && `content=${text(row, "UTM_Content")}`,
    text(row, "Gclid") && `gclid=${text(row, "Gclid")}`,
    text(row, "Fbclid") && `fbclid=${text(row, "Fbclid")}`,
  ].filter(Boolean);

  const screen = [
    text(row, "ScreenWidth") && text(row, "ScreenHeight")
      ? `${text(row, "ScreenWidth")}x${text(row, "ScreenHeight")}`
      : "",
    text(row, "ViewportWidth") && text(row, "ViewportHeight")
      ? `viewport ${text(row, "ViewportWidth")}x${text(row, "ViewportHeight")}`
      : "",
    text(row, "PixelRatio") ? `DPR ${text(row, "PixelRatio")}` : "",
  ].filter(Boolean);

  const details = [
    text(row, "Language") ? `Language: ${text(row, "Language")}` : "",
    text(row, "Languages") ? `Languages: ${text(row, "Languages")}` : "",
    text(row, "Timezone") ? `Timezone: ${text(row, "Timezone")}` : "",
    text(row, "TimezoneOffset") ? `TZ offset: ${text(row, "TimezoneOffset")} min` : "",
    screen.length ? `Screen: ${screen.join(", ")}` : "",
    text(row, "ColorScheme") ? `Theme: ${text(row, "ColorScheme")}` : "",
    text(row, "Platform") ? `Platform: ${text(row, "Platform")}` : "",
    text(row, "HardwareConcurrency") ? `CPU: ${text(row, "HardwareConcurrency")} cores` : "",
    text(row, "DeviceMemory") ? `Memory: ${text(row, "DeviceMemory")} GB` : "",
    text(row, "ConnectionType") ? `Connection: ${text(row, "ConnectionType")}` : "",
    text(row, "TouchSupport") ? `Touch: ${flag(row, "TouchSupport") ? "yes" : "no"}` : "",
    text(row, "ClientTimestamp") ? `Client time: ${text(row, "ClientTimestamp")}` : "",
    text(row, "SessionID") ? `Session: ${text(row, "SessionID")}` : "",
  ].filter(Boolean);

  const cellStyle = "padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top;";

  return `<tr>
    <td style="${cellStyle}color:#64748b;font-weight:700;">#${escapeHtml(String(index + 1))}${text(row, "VisitUID") ? `<div style="font-size:10px;color:#94a3b8;">UID ${escapeHtml(text(row, "VisitUID"))}</div>` : ""}</td>
    <td style="${cellStyle}white-space:nowrap;">${escapeHtml(time)}</td>
    <td style="${cellStyle}">
      <div style="margin-bottom:5px;">${newBadge}${botBadge}</div>
      ${text(row, "IPAddress") ? `<div style="font-family:Consolas,monospace;font-size:11px;color:#1e293b;word-break:break-all;">${escapeHtml(text(row, "IPAddress"))}</div>` : ""}
      ${text(row, "VisitorID") ? `<div style="font-size:10px;color:#94a3b8;word-break:break-all;">Visitor: ${escapeHtml(text(row, "VisitorID"))}</div>` : ""}
    </td>
    <td style="${cellStyle}">
      ${location ? `<div style="color:#1e293b;font-weight:600;">${escapeHtml(location)}</div>` : '<div style="color:#94a3b8;">Location not available</div>'}
      ${text(row, "PostalCode") ? `<div style="font-size:10px;color:#64748b;">PIN: ${escapeHtml(text(row, "PostalCode"))}</div>` : ""}
      ${coordinates ? `<div style="font-size:10px;color:#64748b;">${escapeHtml(coordinates)}</div>` : ""}
    </td>
    <td style="${cellStyle}">
      ${device.length ? detailLine("Device", joinNonEmpty(device, " · ")) : ""}
      ${browser ? detailLine("Browser", browser) : ""}
      ${os ? detailLine("OS", os) : ""}
    </td>
    <td style="${cellStyle}">
      ${text(row, "PageTitle") ? `<div style="font-weight:600;color:#1e293b;margin-bottom:3px;">${escapeHtml(text(row, "PageTitle"))}</div>` : ""}
      ${text(row, "PageURL") ? `<div style="margin-bottom:4px;">${linkHtml(text(row, "PageURL"), text(row, "PagePath") || text(row, "PageURL"))}</div>` : ""}
      ${text(row, "Referrer") ? detailLine("Referrer", text(row, "Referrer")) : ""}
      ${text(row, "ReferrerDomain") ? detailLine("Referrer domain", text(row, "ReferrerDomain")) : ""}
      ${sourceParts.length ? detailLine("UTM", sourceParts.join(" | ")) : ""}
    </td>
    <td style="${cellStyle}">
      ${details.map((line) => `<div style="font-size:10px;line-height:1.5;color:#475569;margin-bottom:2px;">${escapeHtml(line)}</div>`).join("")}
    </td>
  </tr>`;
}

export function visitorDailyReportEmail(
  rows: VisitorRow[],
  range: VisitorReportRange
): VisitorReportEmail {
  const uniqueVisitorIds = new Set(
    rows.map((row) => text(row, "VisitorID") || text(row, "IPAddress") || text(row, "VisitUID") || String(row.VisitUID ?? ""))
  );
  const newVisitors = rows.filter((row) => flag(row, "IsNewVisitor")).length;
  const returning = rows.length - newVisitors;
  const year = new Date().getUTCFullYear();

  const statCard = (label: string, value: string | number, accent: string): string => `
    <td align="center" style="padding:6px;width:25%;">
      <div style="background:#ffffff;border:1px solid #e2e8f0;border-top:3px solid ${accent};border-radius:10px;padding:12px 8px;">
        <div style="font-size:22px;font-weight:800;color:#0f172a;line-height:1.2;">${escapeHtml(String(value))}</div>
        <div style="font-size:10px;font-weight:700;color:#64748b;letter-spacing:1px;text-transform:uppercase;margin-top:4px;">${escapeHtml(label)}</div>
      </div>
    </td>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Website Visitors Report</title></head>
<body style="margin:0;padding:0;background-color:#f0f4f8;font-family:'Segoe UI',Arial,sans-serif;color:#0f172a;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f4f8;padding:28px 12px;">
  <tr><td align="center">
    <table width="920" cellpadding="0" cellspacing="0" style="max-width:920px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
      <tr>
        <td style="background:linear-gradient(135deg,#0a1628 0%,#1a2d4f 60%,#0d3b2e 100%);padding:30px 36px 24px;text-align:center;">
          <div style="margin-bottom:10px;">
            <span style="font-size:21px;font-weight:800;color:#f59e0b;letter-spacing:2px;text-transform:uppercase;">RISHIKA 2K</span>
            <span style="font-size:21px;font-weight:300;color:#e2e8f0;letter-spacing:2px;"> ENTERPRISES</span>
          </div>
          <div style="display:inline-block;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.3);border-radius:8px;padding:8px 18px;">
            <span style="font-size:14px;font-weight:700;color:#fbbf24;">Daily Website Visitors Report - ${escapeHtml(range.dateLabel)}</span>
          </div>
          <p style="margin:12px 0 0;font-size:11px;color:#94a3b8;">All times shown in ${escapeHtml(range.timeZone)}</p>
        </td>
      </tr>
      <tr>
        <td style="padding:22px 28px 8px;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              ${statCard("Total Visits", rows.length, "#f59e0b")}
              ${statCard("Unique Visitors", uniqueVisitorIds.size, "#3b82f6")}
              ${statCard("New Visitors", newVisitors, "#10b981")}
              ${statCard("Returning", returning, "#8b5cf6")}
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 28px 0;">
          <p style="margin:0 0 12px;font-size:13px;color:#475569;line-height:1.6;">Here are all website visitor records captured on <strong>${escapeHtml(range.dateLabel)}</strong>. The full data is also attached as a CSV file.</p>
        </td>
      </tr>
      <tr>
        <td style="padding:0 28px 24px;">
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;font-size:11px;color:#334155;">
            <thead>
              <tr style="background:#f8fafc;">
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">#</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Time</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Visitor / IP</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Location</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Device</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Page / Source</th>
                <th align="left" style="padding:9px 8px;border-bottom:2px solid #cbd5e1;font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Other Details</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((row, index) => renderVisitRow(row, index, range.timeZone)).join("\n")}
            </tbody>
          </table>
        </td>
      </tr>
      <tr>
        <td style="background:#0a1628;padding:20px 28px;text-align:center;">
          <p style="margin:0 0 6px;font-size:11px;color:#94a3b8;">Automated daily visitor report from your website tracking system.</p>
          <p style="margin:0;font-size:10px;color:#475569;">&copy; ${year} Rishika 2K Enterprises. All rights reserved.</p>
        </td>
      </tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  const visitWord = rows.length === 1 ? "visit" : "visits";
  return {
    subject: `Website Visitors Report - ${range.dateLabel} (${rows.length} ${visitWord})`,
    html,
    csvFilename: `website-visitors-${range.ymd}.csv`,
    csvContent: buildCsv(rows),
  };
}
