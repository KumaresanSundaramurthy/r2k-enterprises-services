import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { supportRead, supportWrite } from "./support.db";
import { ATTACHMENTS, COUNTERS, EVENTS, MESSAGES, SLA, TICKETS, TicketPriority } from "./support.constants";

export type Row = Record<string, any>;

export interface Actor {
  uid: number;
  scope: "TenantUser" | "PlatformAdmin" | "System";
  type: "User" | "Support" | "System";
  name: string;
}

export const SYSTEM: Actor = { uid: 0, scope: "System", type: "System", name: "System" };

@Injectable()
export class SupportRepository {
  readonly read: Knex = supportRead;
  readonly write: Knex = supportWrite;

  transaction<T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
    return this.write.transaction(work);
  }

  utcNow(): Knex.Raw {
    return this.write.raw("UTC_TIMESTAMP()");
  }

  utcPlusHours(hours: number): Knex.Raw {
    return this.write.raw("UTC_TIMESTAMP() + INTERVAL ? HOUR", [hours]);
  }

  ticket(ticketUID: number, db: Knex | Knex.Transaction = this.read): Promise<Row | undefined> {
    return db(TICKETS).where({ TicketUID: ticketUID, IsDeleted: 0 }).first();
  }

  // Locks the row so two requests cannot change the same ticket at once
  lockTicket(ticketUID: number, trx: Knex.Transaction): Promise<Row | undefined> {
    return trx(TICKETS).where({ TicketUID: ticketUID, IsDeleted: 0 }).forUpdate().first();
  }

  async updateTicket(ticketUID: number, data: Row, actorUID: number, db: Knex | Knex.Transaction = this.write): Promise<void> {
    await db(TICKETS).where({ TicketUID: ticketUID }).update({ ...data, UpdatedBy: actorUID });
  }

  async nextSequence(fy: string, actorUID: number, trx: Knex.Transaction): Promise<number> {
    await trx.raw(
      `INSERT INTO ${COUNTERS} (FinancialYear, LastSeq, CreatedBy, UpdatedBy) VALUES (?, LAST_INSERT_ID(1), ?, ?)
       ON DUPLICATE KEY UPDATE LastSeq = LAST_INSERT_ID(LastSeq + 1), UpdatedBy = VALUES(UpdatedBy)`,
      [fy, actorUID, actorUID]
    );
    const [rows] = await trx.raw("SELECT LAST_INSERT_ID() AS seq");
    return Number(rows[0].seq);
  }

  async slaPolicy(priority: TicketPriority): Promise<{ response: number; resolution: number }> {
    const row = await this.read(SLA).where({ Priority: priority, IsActive: 1 }).first();
    return { response: Number(row?.FirstResponseHours ?? 24), resolution: Number(row?.ResolutionHours ?? 96) };
  }

  async addMessage(ticket: Row, actor: Actor, message: string, internal: boolean, trx: Knex.Transaction): Promise<number> {
    const [id] = await trx(MESSAGES).insert({
      TicketUID: ticket.TicketUID,
      OrgUID: ticket.OrgUID,
      SenderUserUID: actor.uid,
      SenderScope: actor.scope,
      SenderName: actor.name.slice(0, 150),
      SenderType: actor.type,
      IsInternalNote: internal ? 1 : 0,
      Message: message,
      CreatedBy: actor.uid,
      UpdatedBy: actor.uid,
    });
    return Number(id);
  }

  async addEvent(ticketUID: number, actor: Actor, type: string, oldValue: string | null, newValue: string | null, db: Knex | Knex.Transaction = this.write): Promise<void> {
    await db(EVENTS).insert({
      TicketUID: ticketUID,
      ActorUserUID: actor.uid,
      ActorScope: actor.scope,
      ActorType: actor.type,
      EventType: type,
      OldValue: oldValue?.slice(0, 255) ?? null,
      NewValue: newValue?.slice(0, 255) ?? null,
      CreatedBy: actor.uid,
      UpdatedBy: actor.uid,
    });
  }

  messages(ticketUID: number, includeInternal: boolean): Promise<Row[]> {
    const query = this.read(MESSAGES).where({ TicketUID: ticketUID, IsDeleted: 0 }).orderBy(["CreatedOn", "MessageUID"]);
    if (!includeInternal) query.where({ IsInternalNote: 0 });
    return query;
  }

  // Image files of many tickets at once, for the list thumbnails; files on internal notes stay hidden
  images(ticketUIDs: number[]): Promise<Row[]> {
    if (!ticketUIDs.length) return Promise.resolve([]);
    return this.read({ a: ATTACHMENTS })
      .leftJoin({ m: MESSAGES }, "m.MessageUID", "a.MessageUID")
      .select("a.TicketUID", "a.FilePath", "a.FileName", "a.FileType")
      .whereIn("a.TicketUID", ticketUIDs)
      .where("a.IsDeleted", 0)
      .where("a.FileType", "like", "image/%")
      .where((query) => query.whereNull("a.MessageUID").orWhere("m.IsInternalNote", 0))
      .orderBy("a.AttachUID");
  }

  attachments(ticketUID: number): Promise<Row[]> {
    return this.read(ATTACHMENTS).where({ TicketUID: ticketUID, IsDeleted: 0 }).orderBy("AttachUID");
  }

  events(ticketUID: number): Promise<Row[]> {
    return this.read(EVENTS).where({ TicketUID: ticketUID }).orderBy("EventUID");
  }

  // Public (non-internal) replies per ticket
  async replyCounts(ticketUIDs: number[]): Promise<Map<number, number>> {
    if (!ticketUIDs.length) return new Map();
    const rows: Row[] = await this.read(MESSAGES)
      .select("TicketUID")
      .count({ total: "*" })
      .whereIn("TicketUID", ticketUIDs)
      .where({ IsDeleted: 0, IsInternalNote: 0 })
      .whereNot("SenderType", "System")
      .groupBy("TicketUID");
    return new Map(rows.map((row) => [Number(row.TicketUID), Number(row.total)]));
  }

  async countSince(table: string, where: Row, column = "*"): Promise<number> {
    const total = column === "*" ? "COUNT(*)" : "COALESCE(SUM(??), 0)";
    const row: Row | undefined = await this.read(table)
      .where(where)
      .whereRaw("CreatedOn >= UTC_TIMESTAMP() - INTERVAL 1 HOUR")
      .select(this.read.raw(`${total} AS total`, column === "*" ? [] : [column]))
      .first();
    return Number(row?.total ?? 0);
  }

  applyFilters(query: Knex.QueryBuilder, filters: { status?: string; priority?: string; moduleKey?: string; search?: string }): void {
    if (filters.status && filters.status !== "All") query.where("Status", filters.status);
    if (filters.priority && filters.priority !== "All") query.whereIn("Priority", filters.priority.split(","));
    if (filters.moduleKey) query.whereIn("ModuleKey", filters.moduleKey.split(","));
    if (filters.search) {
      const like = `%${filters.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      query.where((group) => group.where("TicketNumber", "like", like).orWhere("Subject", "like", like));
    }
  }
}
