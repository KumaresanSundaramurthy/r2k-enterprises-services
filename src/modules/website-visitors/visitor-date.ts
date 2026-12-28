import { BadRequestException } from "@nestjs/common";

export const VISITOR_REPORT_TIME_ZONE = "Asia/Kolkata";

export interface VisitorReportRange {
  start: Date;
  end: Date;
  ymd: string;
  dateLabel: string;
  timeZone: string;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(date)
    .filter((part) => part.type !== "literal");
  const map: Record<string, string> = {};
  for (const part of parts) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const truncatedMs = Math.floor(date.getTime() / 1000) * 1000;
  return asUtcMs - truncatedMs;
}

function localMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const utcGuess = Date.UTC(year, month - 1, day, 0, 0, 0);
  let offset = timeZoneOffsetMs(new Date(utcGuess), timeZone);
  let result = utcGuess - offset;
  const secondOffset = timeZoneOffsetMs(new Date(result), timeZone);
  if (secondOffset !== offset) {
    offset = secondOffset;
    result = utcGuess - offset;
  }
  return new Date(result);
}

function normalizeRequestedDate(raw: string | undefined, now: Date): { year: number; month: number; day: number } {
  const input = (raw || "").trim();
  if (!input) {
    const current = zonedParts(now, VISITOR_REPORT_TIME_ZONE);
    const yesterday = new Date(Date.UTC(current.year, current.month - 1, current.day - 1));
    return {
      year: yesterday.getUTCFullYear(),
      month: yesterday.getUTCMonth() + 1,
      day: yesterday.getUTCDate(),
    };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (!match) throw new BadRequestException("date must be in YYYY-MM-DD format");

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    throw new BadRequestException("Invalid date");
  }
  return { year, month, day };
}

/** Resolve one IST day, or yesterday when omitted. */
export function resolveVisitorReportRange(dateParam?: string, now: Date = new Date()): VisitorReportRange {
  const { year, month, day } = normalizeRequestedDate(dateParam, now);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const start = localMidnightToUtc(year, month, day, VISITOR_REPORT_TIME_ZONE);
  const end = localMidnightToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), VISITOR_REPORT_TIME_ZONE);
  const dateLabel = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));

  return {
    start,
    end,
    ymd: `${year}-${pad2(month)}-${pad2(day)}`,
    dateLabel,
    timeZone: VISITOR_REPORT_TIME_ZONE,
  };
}
