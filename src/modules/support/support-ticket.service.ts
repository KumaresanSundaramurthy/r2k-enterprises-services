import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { AttachmentRefDto, CreateTicketDto, ListDto, PresignDto, RateDto, ReplyDto, StatusDto } from "./dto";
import { BackgroundTaskService } from "../../core/background/background-task.service";
import { SupportNotifyService } from "./support-notify.service";
import { SupportStorageService, VerifiedFile } from "./support-storage.service";
import { ATTACHMENTS, LIMIT_FILES_PER_HOUR, LIMIT_REPLIES_PER_HOUR, LIMIT_TICKETS_PER_HOUR, MESSAGES, PRESIGN_LOG, REOPEN_DAYS, STATUSES, TICKETS, TicketPriority, TicketStatus } from "./support.constants";
import { Actor, Row, SupportRepository, SYSTEM } from "./support.repository";
import { fail, financialYear, istRow, toIst } from "./support.util";

export interface TenantCaller {
  orgUID: number;
  orgName: string;
  branchUID: number;
  userUID: number;
  isSuperAdmin: boolean;
  name: string;
  email: string;
}

/* What a signed-in ERP user can do with tickets, plus the ticket rules shared with the admin queue. */
@Injectable()
export class SupportTicketService {
  constructor(
    private readonly repo: SupportRepository,
    private readonly storage: SupportStorageService,
    private readonly notify: SupportNotifyService,
    private readonly background: BackgroundTaskService
  ) {}

  async presign(caller: TenantCaller, dto: PresignDto): Promise<{ Uploads: unknown[] }> {
    const used = await this.repo.countSince(PRESIGN_LOG, { Scope: "TenantUser", UserUID: caller.userUID }, "FileCount");
    if (used + dto.Files.length > LIMIT_FILES_PER_HOUR) fail("Too many uploads. Please try again later.", 429);
    const uploads = await this.storage.presign(this.prefix(caller), dto.Files);
    await this.logPresign(caller.orgUID, caller.userUID, "TenantUser", uploads.map((item) => String(item.objectKey)));
    return { Uploads: uploads };
  }

  /** One file per request, which keeps each request under the host's body limit. */
  async upload(caller: TenantCaller, file?: Express.Multer.File): Promise<Row> {
    if (!file?.size) fail("Please choose a file.");
    const used = await this.repo.countSince(PRESIGN_LOG, { Scope: "TenantUser", UserUID: caller.userUID }, "FileCount");
    if (used + 1 > LIMIT_FILES_PER_HOUR) fail("Too many uploads. Please try again later.", 429);
    const saved = await this.storage.store(this.prefix(caller), file as Express.Multer.File);
    await this.logPresign(caller.orgUID, caller.userUID, "TenantUser", [String(saved.objectKey)]);
    return saved;
  }

  async logPresign(orgUID: number, userUID: number, scope: "TenantUser" | "PlatformAdmin", keys: string[]): Promise<void> {
    await this.repo.write(PRESIGN_LOG).insert({ OrgUID: orgUID, UserUID: userUID, Scope: scope, FileCount: keys.length, ObjectKeys: JSON.stringify(keys), CreatedBy: userUID, UpdatedBy: userUID });
  }

  async list(caller: TenantCaller, dto: ListDto): Promise<Row> {
    const pageNo = dto.pageNo ?? 1;
    const limit = dto.rowLimit ?? 30;
    const filtered = this.visible(caller);
    this.repo.applyFilters(filtered, dto);
    const [{ total }] = (await filtered.clone().count({ total: "*" })) as Row[];
    const rows: Row[] = await filtered
      .select("*")
      .orderByRaw("COALESCE(LastReplyOn, CreatedOn) DESC")
      .limit(limit)
      .offset((pageNo - 1) * limit);
    const uids = rows.map((row) => Number(row.TicketUID));
    const [replies, files, stats] = await Promise.all([this.repo.replyCounts(uids), this.repo.images(uids), this.stats(caller)]);
    const images = new Map<number, { url: string; name: string }[]>();
    for (const file of files) {
      const url = await this.storage.downloadUrl(file.FilePath, file.FileName, file.FileType);
      const uid = Number(file.TicketUID);
      images.set(uid, [...(images.get(uid) ?? []), { url, name: String(file.FileName) }]);
    }
    return {
      Data: rows.map((row) => ({ ...this.present(row, replies.get(Number(row.TicketUID)) ?? 0), Images: images.get(Number(row.TicketUID)) ?? [] })),
      Total: Number(total),
      PageNo: pageNo,
      Stats: stats,
    };
  }

  async stats(caller: TenantCaller): Promise<Record<string, number>> {
    // Unread is always the caller's own tickets, so an admin's badge never sticks on someone else's
    const [rows, unread] = (await Promise.all([
      this.visible(caller).select("Status").count({ total: "*" }).groupBy("Status"),
      this.repo.read(TICKETS).where({ OrgUID: caller.orgUID, CreatedByUserUID: caller.userUID, UnreadByUser: 1, IsDeleted: 0 }).count({ total: "*" }).first(),
    ])) as [Row[], Row | undefined];
    const stats: Record<string, number> = { All: 0, ...Object.fromEntries(STATUSES.map((status) => [status, 0])) };
    for (const row of rows) {
      stats[row.Status] = Number(row.total);
      stats.All += Number(row.total);
    }
    stats.Unread = Number(unread?.total ?? 0);
    return stats;
  }

  async detail(caller: TenantCaller, ticketUID: number): Promise<Row> {
    const ticket = await this.own(caller, ticketUID);
    if (Number(ticket.CreatedByUserUID) === caller.userUID && Number(ticket.UnreadByUser)) {
      await this.repo.updateTicket(ticketUID, { UnreadByUser: 0 }, caller.userUID);
      ticket.UnreadByUser = 0;
    }
    return this.thread(ticket, false);
  }

  async thread(ticket: Row, includeInternal: boolean): Promise<Row> {
    const ticketUID = Number(ticket.TicketUID);
    const [messages, attachments, events] = await Promise.all([
      this.repo.messages(ticketUID, includeInternal),
      this.repo.attachments(ticketUID),
      this.repo.events(ticketUID),
    ]);
    const shown = new Set(messages.map((message) => Number(message.MessageUID)));
    // Files on internal notes stay hidden along with the note
    const files = await Promise.all(
      attachments
        .filter((file) => file.MessageUID === null || shown.has(Number(file.MessageUID)))
        .map(async (file) => ({
          AttachUID: Number(file.AttachUID),
          MessageUID: file.MessageUID === null ? null : Number(file.MessageUID),
          FileName: file.FileName,
          FileType: file.FileType,
          FileSize: Number(file.FileSize),
          Url: await this.storage.downloadUrl(file.FilePath, file.FileName, file.FileType),
        }))
    );
    const replies = messages.filter((message) => message.SenderType !== "System" && !Number(message.IsInternalNote)).length;
    return {
      Ticket: this.present(ticket, replies),
      Attachments: files,
      Messages: messages.map((message) => ({ ...this.presentMessage(message), Attachments: files.filter((file) => file.MessageUID === Number(message.MessageUID)) })),
      Events: events.filter((event) => includeInternal || event.EventType !== "SlaBreached").map((event) => istRow(event)),
    };
  }

  async create(caller: TenantCaller, dto: CreateTicketDto): Promise<Row> {
    const existing = await this.findByRequestId(caller, dto.ClientRequestId);
    if (existing) return this.createdResponse(existing);

    const made = await this.repo.countSince(TICKETS, { CreatedByUserUID: caller.userUID });
    if (made >= LIMIT_TICKETS_PER_HOUR) fail("Too many tickets in the last hour. Please try again later.", 429);
    if (dto.ParentTicketUID) await this.own(caller, dto.ParentTicketUID);
    const diagnostics = this.diagnostics(dto.DiagnosticsJson);
    const files = await this.storage.verify(this.prefix(caller), dto.Attachments);
    const priority: TicketPriority = dto.Priority ?? "Medium";
    const sla = await this.repo.slaPolicy(priority);
    const actor = this.actor(caller);
    const fy = financialYear();

    let ticketUID: number;
    try {
      ticketUID = await this.repo.transaction(async (trx) => {
        const sequence = await this.repo.nextSequence(fy, caller.userUID, trx);
        const [id] = await trx(TICKETS).insert({
          TicketNumber: `TKT-${fy}-${String(sequence).padStart(4, "0")}`,
          ClientRequestId: dto.ClientRequestId || null,
          ParentTicketUID: dto.ParentTicketUID ?? null,
          OrgUID: caller.orgUID,
          OrgName: caller.orgName.slice(0, 200),
          BranchUID: caller.branchUID,
          CreatedByUserUID: caller.userUID,
          CreatedByName: caller.name.slice(0, 150),
          CreatedByEmail: caller.email.slice(0, 200),
          ModuleKey: dto.ModuleKey || "general",
          Category: dto.Category ?? "Question",
          Priority: priority,
          Source: dto.Source ?? "Web",
          Subject: dto.Subject,
          Description: dto.Description,
          DiagnosticsJson: diagnostics,
          FirstResponseDueOn: this.repo.utcPlusHours(sla.response),
          ResolutionDueOn: this.repo.utcPlusHours(sla.resolution),
          StatusChangedOn: this.repo.utcNow(),
          CreatedBy: caller.userUID,
          UpdatedBy: caller.userUID,
        });
        await this.addFiles(files, Number(id), caller.orgUID, null, actor, trx);
        await this.repo.addEvent(Number(id), actor, "Created", null, "Open", trx);
        return Number(id);
      });
    } catch (err) {
      // Two identical submits at the same moment: return the one that was saved
      const saved = (err as { code?: string }).code === "ER_DUP_ENTRY" ? await this.findByRequestId(caller, dto.ClientRequestId) : undefined;
      if (saved) return this.createdResponse(saved);
      throw err;
    }

    const ticket = (await this.repo.ticket(ticketUID, this.repo.write)) as Row;
    // Emails go after the response, so the user does not wait for the mail server
    this.background.run("Support ticket notices", async () => {
      await Promise.all([
        this.notify.toCreator(ticket, "We received your ticket", ["Our support team will get back to you."], { inApp: true }),
        this.notify.toSupport(ticket, "New support ticket", [dto.Description, `Diagnostics: ${diagnostics ?? "none"}`]),
      ]);
    });
    return this.createdResponse(ticket);
  }

  async reply(caller: TenantCaller, dto: ReplyDto): Promise<Row> {
    await this.own(caller, dto.TicketUID);
    const sent = await this.repo.countSince(MESSAGES, { SenderScope: "TenantUser", SenderUserUID: caller.userUID });
    if (sent >= LIMIT_REPLIES_PER_HOUR) fail("Too many replies in the last hour. Please try again later.", 429);
    const files = await this.storage.verify(this.prefix(caller), dto.Attachments);
    const actor = this.actor(caller);

    const messageUID = await this.repo.transaction(async (trx) => {
      const ticket = (await this.repo.lockTicket(dto.TicketUID, trx)) as Row;
      await this.assertNotMerged(ticket);
      if (ticket.Status === "Resolved" || ticket.Status === "Closed") {
        this.assertReopenable(ticket);
        await this.reopen(ticket, actor, ticket.AssignedToAgentUID ? "InProgress" : "Open", trx);
      }
      const id = await this.repo.addMessage(ticket, actor, dto.Message, false, trx);
      await this.addFiles(files, dto.TicketUID, Number(ticket.OrgUID), id, actor, trx);
      const change: Row = { LastReplyOn: this.repo.utcNow(), LastReplyByType: "User", UnreadBySupport: 1 };
      if (ticket.Status === "WaitingOnUser") Object.assign(change, { Status: "InProgress", StatusChangedOn: this.repo.utcNow(), WaitingNudgeSentOn: null });
      await this.repo.updateTicket(dto.TicketUID, change, caller.userUID, trx);
      return id;
    });

    const ticket = (await this.repo.ticket(dto.TicketUID, this.repo.write)) as Row;
    this.background.run("Support reply notice", () => this.notify.toSupport(ticket, "User replied", [dto.Message]));
    const message: Row | undefined = await this.repo.write(MESSAGES).where({ MessageUID: messageUID }).first();
    return { Data: this.presentMessage(message as Row) };
  }

  async updateStatus(caller: TenantCaller, dto: StatusDto): Promise<Row> {
    if (dto.Status !== "Closed" && dto.Status !== "Open") fail("You can only close or reopen a ticket.", 403);
    await this.own(caller, dto.TicketUID);
    const actor = this.actor(caller);
    await this.repo.transaction(async (trx) => {
      const ticket = (await this.repo.lockTicket(dto.TicketUID, trx)) as Row;
      await this.assertNotMerged(ticket);
      if (dto.Status === "Closed") {
        if (ticket.Status === "Closed") fail("This ticket is already closed.");
        await this.setStatus(ticket, actor, "Closed", { UnreadBySupport: 1 }, trx);
        return;
      }
      if (ticket.Status !== "Resolved" && ticket.Status !== "Closed") fail("This ticket is already open.");
      this.assertReopenable(ticket);
      await this.reopen(ticket, actor, ticket.AssignedToAgentUID ? "InProgress" : "Open", trx);
    });
    return { Ticket: this.present((await this.repo.ticket(dto.TicketUID, this.repo.write)) as Row) };
  }

  async rate(caller: TenantCaller, dto: RateDto): Promise<void> {
    const ticket = await this.own(caller, dto.TicketUID);
    if (Number(ticket.CreatedByUserUID) !== caller.userUID) fail("Only the person who raised the ticket can rate it.", 403);
    await this.saveRating(ticket, dto.Rating, dto.Comment, this.actor(caller));
  }

  async saveRating(ticket: Row, rating: number, comment: string | undefined, actor: Actor): Promise<void> {
    await this.repo.transaction(async (trx) => {
      // The conditions are in the update itself, so a ticket is rated only once
      const changed = await trx(TICKETS)
        .where({ TicketUID: ticket.TicketUID })
        .whereIn("Status", ["Resolved", "Closed"])
        .whereNull("SatisfactionRating")
        .update({ SatisfactionRating: rating, SatisfactionComment: comment || null, UpdatedBy: actor.uid });
      if (!changed) fail("This ticket cannot be rated.");
      await this.repo.addEvent(Number(ticket.TicketUID), actor, "Rated", null, String(rating), trx);
    });
  }

  /** Plain status change, shared with the admin queue. */
  async setStatus(ticket: Row, actor: Actor, status: TicketStatus, extra: Row, trx: Knex.Transaction): Promise<void> {
    const change: Row = { ...extra, Status: status, StatusChangedOn: this.repo.utcNow(), ReminderSentOn: null, WaitingNudgeSentOn: null };
    if (status === "Resolved") Object.assign(change, { ResolvedOn: this.repo.utcNow(), ClosedOn: null });
    if (status === "Closed") change.ClosedOn = this.repo.utcNow();
    await this.repo.updateTicket(Number(ticket.TicketUID), change, actor.uid, trx);
    await this.repo.addEvent(Number(ticket.TicketUID), actor, "StatusChanged", ticket.Status, status, trx);
  }

  /** Brings a resolved or closed ticket back: new deadlines, cleared reminders and rating. */
  async reopen(ticket: Row, actor: Actor, status: TicketStatus, trx: Knex.Transaction): Promise<void> {
    const ticketUID = Number(ticket.TicketUID);
    const sla = await this.repo.slaPolicy(ticket.Priority);
    const byAgent = actor.type === "Support";
    const change: Row = {
      Status: status,
      StatusChangedOn: this.repo.utcNow(),
      ReopenedCount: Math.min(255, Number(ticket.ReopenedCount) + 1),
      ResolvedOn: null,
      ClosedOn: null,
      ReminderSentOn: null,
      WaitingNudgeSentOn: null,
      ResolutionBreachedOn: null,
      ResolutionDueOn: this.repo.utcPlusHours(sla.resolution),
      SatisfactionRating: null,
      SatisfactionComment: null,
      UnreadBySupport: byAgent ? 0 : 1,
      UnreadByUser: byAgent ? 1 : 0,
    };
    if (!ticket.FirstRespondedOn) Object.assign(change, { FirstResponseBreachedOn: null, FirstResponseDueOn: this.repo.utcPlusHours(sla.response) });
    if (ticket.SatisfactionRating) await this.repo.addEvent(ticketUID, actor, "RatingClearedOnReopen", `${ticket.SatisfactionRating}/5 ${ticket.SatisfactionComment ?? ""}`.trim(), null, trx);
    await this.repo.updateTicket(ticketUID, change, actor.uid, trx);
    await this.repo.addEvent(ticketUID, actor, "Reopened", ticket.Status, status, trx);
    await this.repo.addMessage(ticket, SYSTEM, `Ticket reopened by ${actor.name}.`, false, trx);
    Object.assign(ticket, { Status: status });
  }

  async addFiles(files: VerifiedFile[], ticketUID: number, orgUID: number, messageUID: number | null, actor: Actor, trx: Knex.Transaction): Promise<void> {
    if (!files.length) return;
    await trx(ATTACHMENTS).insert(
      files.map((file) => ({
        ...file,
        TicketUID: ticketUID,
        MessageUID: messageUID,
        OrgUID: orgUID,
        UploadedByUserUID: actor.uid,
        UploadedByScope: actor.scope,
        CreatedBy: actor.uid,
        UpdatedBy: actor.uid,
      }))
    );
  }

  async assertNotMerged(ticket: Row): Promise<void> {
    if (!ticket.MergedIntoTicketUID) return;
    const target = await this.repo.ticket(Number(ticket.MergedIntoTicketUID));
    fail(`This ticket was merged into ${target?.TicketNumber ?? "another ticket"}.`, 409, {
      redirectTicketUID: Number(ticket.MergedIntoTicketUID),
      redirectTicketNumber: target?.TicketNumber ?? null,
    });
  }

  present(row: Row, replyCount?: number): Row {
    const { ClientRequestId, CreatedByEmail, CreatedBy, UpdatedBy, UpdatedOn, IsDeleted, ...ticket } = row;
    return { ...istRow(ticket), TicketUID: Number(ticket.TicketUID), ...(replyCount === undefined ? {} : { ReplyCount: replyCount }) };
  }

  presentMessage(message: Row): Row {
    return {
      MessageUID: Number(message.MessageUID),
      SenderUserUID: Number(message.SenderUserUID),
      SenderName: message.SenderName,
      SenderType: message.SenderType,
      IsInternalNote: Number(message.IsInternalNote),
      Message: message.Message,
      CreatedOn: toIst(message.CreatedOn),
    };
  }

  private assertReopenable(ticket: Row): void {
    if (ticket.Status !== "Closed" || !ticket.ClosedOn) return;
    const closed = Date.parse(`${String(ticket.ClosedOn).replace(" ", "T")}Z`);
    if (Date.now() - closed > REOPEN_DAYS * 86400000) fail("The reopen window has expired. Please create a follow-up ticket.", 400, { followUpTicketUID: Number(ticket.TicketUID) });
  }

  private visible(caller: TenantCaller): Knex.QueryBuilder {
    const query = this.repo.read(TICKETS).where({ OrgUID: caller.orgUID, IsDeleted: 0 });
    if (!caller.isSuperAdmin) query.where({ CreatedByUserUID: caller.userUID });
    return query;
  }

  // Another user's or organisation's ticket looks exactly like a missing one
  private async own(caller: TenantCaller, ticketUID: number): Promise<Row> {
    const ticket: Row | undefined = await this.visible(caller).where({ TicketUID: ticketUID }).first();
    if (!ticket) fail("Ticket not found.", 404);
    return ticket;
  }

  private async findByRequestId(caller: TenantCaller, requestId?: string): Promise<Row | undefined> {
    if (!requestId) return undefined;
    return this.repo.write(TICKETS).where({ OrgUID: caller.orgUID, CreatedByUserUID: caller.userUID, ClientRequestId: requestId, IsDeleted: 0 }).first();
  }

  private createdResponse(ticket: Row): Row {
    return { TicketUID: Number(ticket.TicketUID), TicketNumber: ticket.TicketNumber, Ticket: this.present(ticket) };
  }

  private actor(caller: TenantCaller): Actor {
    return { uid: caller.userUID, scope: "TenantUser", type: "User", name: caller.name };
  }

  private prefix(caller: TenantCaller): string {
    return `support/${caller.orgUID}/${caller.userUID}/`;
  }

  private diagnostics(json?: string): string | null {
    if (!json) return null;
    try {
      return JSON.stringify(JSON.parse(json));
    } catch {
      return fail("DiagnosticsJson is not valid JSON.");
    }
  }
}
