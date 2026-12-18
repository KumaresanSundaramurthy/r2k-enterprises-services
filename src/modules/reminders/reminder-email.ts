import { escapeHtml } from "../../common/utils/php-compat";

export interface ReminderTokenData {
  CustomerName: string;
  InvoiceNo: string;
  InvoiceDate: string;
  DueDate: string;
  DueAmount: string;
  CompanyName: string;
}

/** Replace {{Token}} placeholders in a template string with HTML-escaped values. */
export function renderTemplate(template: string, data: ReminderTokenData): string {
  if (!template) return template ?? "";
  return template
    .replace(/\{\{CustomerName\}\}/g, escapeHtml(data.CustomerName ?? ""))
    .replace(/\{\{InvoiceNo\}\}/g,    escapeHtml(data.InvoiceNo    ?? ""))
    .replace(/\{\{InvoiceDate\}\}/g,  escapeHtml(data.InvoiceDate  ?? ""))
    .replace(/\{\{DueDate\}\}/g,      escapeHtml(data.DueDate      ?? ""))
    .replace(/\{\{DueAmount\}\}/g,    escapeHtml(data.DueAmount    ?? ""))
    .replace(/\{\{CompanyName\}\}/g,  escapeHtml(data.CompanyName  ?? ""));
}

/**
 * Build a customer-facing payment reminder email from org-defined subject + body templates.
 * The body HTML is from Summernote (trusted admin input); only token values are escaped.
 */
export function buildReminderEmail(
  mailSubject: string,
  mailBody: string,
  data: ReminderTokenData
): { subject: string; html: string } {
  const subject = renderTemplate(mailSubject, data);
  const body    = renderTemplate(mailBody, data);
  const orgName = escapeHtml(data.CompanyName ?? "");

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:36px 16px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.07);">
      <tr>
        <td style="background:linear-gradient(135deg,#0a1628,#1a2d4f);padding:28px 36px;">
          <div>
            <span style="font-size:18px;font-weight:800;color:#f59e0b;">RISHIKA 2K</span>
            <span style="font-size:18px;font-weight:300;color:#e2e8f0;"> ENTERPRISES</span>
          </div>
          <p style="margin:4px 0 0;font-size:11px;color:#64748b;letter-spacing:2px;text-transform:uppercase;">Payment Reminder</p>
        </td>
      </tr>
      <tr>
        <td style="padding:36px;font-size:14px;color:#374151;line-height:1.8;">
          ${body}
        </td>
      </tr>
      <tr>
        <td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 36px;text-align:center;">
          <p style="margin:0;font-size:11px;color:#94a3b8;">This is an automated payment reminder from ${orgName}. Please do not reply to this email.</p>
        </td>
      </tr>
    </table>
  </td></tr>
</table>
</body></html>`;

  return { subject, html };
}
