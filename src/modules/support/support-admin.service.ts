import { Injectable } from "@nestjs/common";
import { AdminPresignDto, AdminReplyDto, AssignDto, MergeDto, PriorityDto, QueueDto, StatusDto } from "./dto";
import { BackgroundTaskService } from "../../core/background/background-task.service";
import { SupportNotifyService } from "./support-notify.service";
import { SupportStorageService } from "./support-storage.service";
import { SupportTicketService } from "./support-ticket.service";
import { CANNED, MESSAGES, TICKETS } from "./support.constants";
import { Actor, Row, SupportRepository, SYSTEM } from "./support.repository";
import { fail, istRow } from "./support.util";

export interface Agent {
  agentUID: number;
  agentName: string;
}

/* The platform staff queue: works across every organisation. */
@Injectable()
export class SupportAdminService {
  constructor(
    private readonly repo: SupportRepository,
    private readonly tickets: SupportTicketService,
    private readonly storage: SupportStorageService,
    private readonly notify: SupportNotifyService,
    private readonly background: BackgroundTaskService
  ) {}

  async queue(dto: QueueDto): Promise<Row> {
    const pageNo = dto.pageNo ?? 1;
    const limit = dto.rowLimit ?? 30;
    const query = this.repo.read(TICKETS).where({ IsDeleted: 0 });
    this.repo.applyFilters(query, dto);
    if (dto.orgUID) query.where("OrgUID", dto.orgUID);
    if (dto.assignedTo) query.where("AssignedToAgentUID", dto.assignedTo);
    if (dto.unassigned === "1") query.whereNull("AssignedToAgentUID");
    if (dto.slaBreached === "1") query.where((group) => group.whereNotNull("FirstResponseBreachedOn").orWhereNotNull("ResolutionBreachedOn"));
    const [{ total }] = (await query.clone().count({ total: "*" })) as Row[];
    const rows: Row[] = await query.select("*").orderByRaw("FIELD(Status,'Resolved','Closed'), COALESCE(LastReplyOn, CreatedOn) DESC").limit(limit).offset((pageNo - 1) * limit);
    const replies = await this.repo.replyCounts(rows.map((row) => Number(row.TicketUID)));
    return {
      Data: rows.map((row) => ({ ...this.tickets.present(row, replies.get(Number(row.TicketUID)) ?? 0), CreatedByEmail: row.CreatedByEmail })),
      Total: Number(total),
      PageNo: pageNo,
    };
  }

  async detail(ticketUID: number): Promise<Row> {
    const ticket = await this.find(ticketUID);
    if (Number(ticket.UnreadBySupport)) {
      await this.repo.updateTicket(ticketUID, { UnreadBySupport: 0 }, 0);
      ticket.UnreadBySupport = 0;
    }
    const thread = await this.tickets.thread(ticket, true);
    return { ...thread, Ticket: { ...thread.Ticket, CreatedByEmail: ticket.CreatedByEmail } };
  }

  async presign(agent: Agent, dto: AdminPresignDto): Promise<{ Uploads: unknown[] }> {
    const ticket = await this.find(dto.TicketUID);
    const uploads = await this.storage.presign(this.prefix(ticket, agent), dto.Files);
    await this.tickets.logPresign(Number(ticket.OrgUID), agent.agentUID, "PlatformAdmin", uploads.map((item) => String(item.objectKey)));
    return { Uploads: uploads };
  }

  async reply(agent: Agent, dto: AdminReplyDto): Promise<Row> {
    const found = await this.find(dto.TicketUID);
    const internal = dto.IsInternalNote === 1;
    const files = await this.storage.verify(this.prefix(found, agent), dto.Attachments);
    const actor = this.actor(agent);

    const messageUID = await this.repo.transaction(async (trx) => {
      const ticket = (await this.repo.lockTicket(dto.TicketUID, trx)) as Row;
      await this.tickets.assertNotMerged(ticket);
      const id = await this.repo.addMessage(ticket, actor, dto.Message, internal, trx);
      await this.tickets.addFiles(files, dto.TicketUID, Number(ticket.OrgUID), id, actor, trx);
      // An internal note changes nothing the user can see
      if (internal) return id;
      const change: Row = { LastReplyOn: this.repo.utcNow(), LastReplyByType: "Support", UnreadByUser: 1, UnreadBySupport: 0 };
      if (!ticket.FirstRespondedOn) change.FirstRespondedOn = this.repo.utcNow();
      if (ticket.Status === "Open") await this.tickets.setStatus(ticket, actor, "InProgress", change, trx);
      else await this.repo.updateTicket(dto.TicketUID, change, agent.agentUID, trx);
      return id;
    });

    if (!internal) {
      const ticket = await this.find(dto.TicketUID);
      this.background.run("Support reply notice", () => this.notify.toCreator(ticket, "Support replied to your ticket", [dto.Message], { inApp: true }));
    }
    const message: Row | undefined = await this.repo.write(MESSAGES).where({ MessageUID: messageUID }).first();
    return { Data: this.tickets.presentMessage(message as Row) };
  }

  async assign(agent: Agent, dto: AssignDto): Promise<void> {
    const ticket = await this.find(dto.TicketUID);
    await this.repo.transaction(async (trx) => {
      await this.repo.updateTicket(dto.TicketUID, { AssignedToAgentUID: dto.AssignedToAgentUID, AssignedToName: dto.AssignedToName }, agent.agentUID, trx);
      await this.repo.addEvent(dto.TicketUID, this.actor(agent), "Assigned", ticket.AssignedToName ?? null, dto.AssignedToName, trx);
    });
  }

  async updateStatus(agent: Agent, dto: StatusDto): Promise<void> {
    await this.find(dto.TicketUID);
    const actor = this.actor(agent);
    const changed = await this.repo.transaction(async (trx) => {
      const ticket = (await this.repo.lockTicket(dto.TicketUID, trx)) as Row;
      await this.tickets.assertNotMerged(ticket);
      if (ticket.Status === dto.Status) return false;
      const wasDone = ticket.Status === "Resolved" || ticket.Status === "Closed";
      if (wasDone && dto.Status !== "Resolved" && dto.Status !== "Closed") await this.tickets.reopen(ticket, actor, dto.Status, trx);
      else await this.tickets.setStatus(ticket, actor, dto.Status, { UnreadByUser: 1 }, trx);
      return true;
    });
    if (changed && dto.Status === "Resolved") {
      const ticket = await this.find(dto.TicketUID);
      this.background.run("Support resolved notice", () => this.notify.toCreator(ticket, "Your ticket is resolved", ["Reply in the app within 7 days if you still need help."], { inApp: true, ratingLink: true }));
    }
  }

  async updatePriority(agent: Agent, dto: PriorityDto): Promise<void> {
    const ticket = await this.find(dto.TicketUID);
    const sla = await this.repo.slaPolicy(dto.Priority);
    const change: Row = { Priority: dto.Priority };
    if (!ticket.FirstRespondedOn) change.FirstResponseDueOn = this.repo.utcPlusHours(sla.response);
    if (ticket.Status !== "Resolved" && ticket.Status !== "Closed") change.ResolutionDueOn = this.repo.utcPlusHours(sla.resolution);
    await this.repo.transaction(async (trx) => {
      await this.repo.updateTicket(dto.TicketUID, change, agent.agentUID, trx);
      await this.repo.addEvent(dto.TicketUID, this.actor(agent), "PriorityChanged", ticket.Priority, dto.Priority, trx);
    });
  }

  async merge(agent: Agent, dto: MergeDto): Promise<void> {
    if (dto.TicketUID === dto.MergedIntoTicketUID) fail("A ticket cannot be merged into itself.");
    const source = await this.find(dto.TicketUID);
    const target = await this.find(dto.MergedIntoTicketUID);
    // Merging across organisations would show one customer another's ticket number
    if (Number(source.OrgUID) !== Number(target.OrgUID)) fail("Tickets from different organisations cannot be merged.");
    if (source.MergedIntoTicketUID || target.MergedIntoTicketUID) fail("One of these tickets is already merged.");
    const actor = this.actor(agent);
    await this.repo.transaction(async (trx) => {
      await this.tickets.setStatus(source, actor, "Closed", { MergedIntoTicketUID: target.TicketUID }, trx);
      await this.repo.addEvent(dto.TicketUID, actor, "Merged", source.TicketNumber, target.TicketNumber, trx);
      await this.repo.addMessage(source, SYSTEM, `This ticket was merged into ${target.TicketNumber}.`, false, trx);
      await this.repo.addMessage(target, SYSTEM, `Ticket ${source.TicketNumber} was merged into this one.`, false, trx);
    });
  }

  async canned(moduleKey?: string): Promise<Row[]> {
    const query = this.repo.read(CANNED).select("CannedUID", "ModuleKey", "Title", "Body").where({ IsActive: 1 }).orderBy("Title");
    if (moduleKey) query.whereIn("ModuleKey", [moduleKey, "general"]);
    return (await query).map((row) => istRow(row));
  }

  private async find(ticketUID: number): Promise<Row> {
    const ticket = await this.repo.ticket(ticketUID, this.repo.write);
    if (!ticket) fail("Ticket not found.", 404);
    return ticket;
  }

  private actor(agent: Agent): Actor {
    return { uid: agent.agentUID, scope: "PlatformAdmin", type: "Support", name: agent.agentName };
  }

  private prefix(ticket: Row, agent: Agent): string {
    return `support/${ticket.OrgUID}/agent/${agent.agentUID}/`;
  }
}
