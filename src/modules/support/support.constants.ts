export const TICKETS = "Support.SupportTicketsTbl";
export const MESSAGES = "Support.SupportTicketMessagesTbl";
export const ATTACHMENTS = "Support.SupportTicketAttachmentsTbl";
export const EVENTS = "Support.SupportTicketEventsTbl";
export const COUNTERS = "Support.SupportTicketCountersTbl";
export const SLA = "Support.SupportSlaPoliciesTbl";
export const CANNED = "Support.SupportCannedResponsesTbl";
export const PRESIGN_LOG = "Support.SupportPresignLogTbl";

export const STATUSES = ["Open", "InProgress", "WaitingOnUser", "Resolved", "Closed"] as const;
export const PRIORITIES = ["Low", "Medium", "High", "Urgent"] as const;
export const CATEGORIES = ["Bug", "Question", "Billing", "Feature", "DataSync", "Printing", "Access", "Other"] as const;
export type TicketStatus = (typeof STATUSES)[number];
export type TicketPriority = (typeof PRIORITIES)[number];

// Allowed upload types and the file extension each is stored with
export const FILE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export const REOPEN_DAYS = 14;
export const LIMIT_TICKETS_PER_HOUR = 10;
export const LIMIT_REPLIES_PER_HOUR = 30;
export const LIMIT_FILES_PER_HOUR = 25;
