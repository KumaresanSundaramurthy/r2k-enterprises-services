import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

type Row = Record<string, unknown>;

export interface TodoFilter {
  Tab:      string;
  Priority: string;
  MyOnly:   boolean;
  Search:   string;
}

const TABLE = "Task.TodoTbl";

@Injectable()
export class TodosRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  private _base(orgUID: number, userUID: number, filter: TodoFilter): Knex.QueryBuilder {
    const q = this.read(TABLE + " as t")
      .select(
        "t.*",
        this.read.raw("CONCAT(IFNULL(a.FirstName,''), ' ', IFNULL(a.LastName,'')) AS AssignedName"),
      )
      .leftJoin("Users.UserTbl as a", "a.UserUID", "t.AssignedToUID")
      .where({ "t.OrgUID": orgUID, "t.IsDeleted": 0 });

    const today = new Date().toISOString().split("T")[0];
    const tab   = (filter.Tab || "open").toLowerCase();

    if (tab === "open")          q.whereIn("t.Status", ["Open", "InProgress", "OnHold"]);
    else if (tab === "overdue")  q.whereNotIn("t.Status", ["Completed", "Cancelled"]).where("t.DueDate", "<", today).whereNotNull("t.DueDate");
    else if (tab === "duetoday") q.whereNotIn("t.Status", ["Completed", "Cancelled"]).where("t.DueDate", today);
    else if (tab === "completed") q.whereIn("t.Status", ["Completed", "Cancelled"]);

    if (filter.MyOnly && userUID > 0) q.where("t.AssignedToUID", userUID);
    if (filter.Priority) q.where("t.Priority", filter.Priority);
    if (filter.Search) {
      const like = `%${filter.Search}%`;
      q.where(function () {
        this.where("t.Title", "like", like).orWhere("t.Description", "like", like);
      });
    }

    return q;
  }

  async list(orgUID: number, userUID: number, filter: TodoFilter, limit: number, offset: number): Promise<Row[]> {
    return this._base(orgUID, userUID, filter).orderBy("t.TodoUID", "desc").limit(limit).offset(offset);
  }

  async count(orgUID: number, userUID: number, filter: TodoFilter): Promise<number> {
    const r = await this._base(orgUID, userUID, filter).clearSelect().count("* as cnt").first() as Row | undefined;
    return parseInt(String(r?.cnt ?? 0), 10);
  }

  async stats(orgUID: number, userUID: number): Promise<Row> {
    const today = new Date().toISOString().split("T")[0];
    const r = await this.read(TABLE)
      .select(
        this.read.raw("SUM(CASE WHEN Status IN ('Open','InProgress','OnHold') THEN 1 ELSE 0 END) AS active"),
        this.read.raw("SUM(CASE WHEN Status NOT IN ('Completed','Cancelled') AND DueDate < ? AND DueDate IS NOT NULL THEN 1 ELSE 0 END) AS overdue", [today]),
        this.read.raw("SUM(CASE WHEN Status NOT IN ('Completed','Cancelled') AND DueDate = ? THEN 1 ELSE 0 END) AS today", [today]),
        this.read.raw("SUM(CASE WHEN Status IN ('Completed','Cancelled') THEN 1 ELSE 0 END) AS completed"),
      )
      .where({ OrgUID: orgUID, IsDeleted: 0, AssignedToUID: userUID })
      .first() as Row | undefined;
    return r ?? { active: 0, overdue: 0, today: 0, completed: 0 };
  }

  async users(orgUID: number): Promise<Row[]> {
    return this.read("Users.UserTbl")
      .select("UserUID", this.read.raw("CONCAT(FirstName, ' ', IFNULL(LastName,'')) AS FullName"))
      .where({ OrgUID: orgUID, IsDeleted: 0, HasLoginAccess: 1 })
      .orderBy("FirstName");
  }

  async getById(orgUID: number, todoUID: number): Promise<Row | null> {
    const row = await this.read(TABLE + " as t")
      .select(
        "t.*",
        this.read.raw("CONCAT(IFNULL(a.FirstName,''), ' ', IFNULL(a.LastName,'')) AS AssignedName"),
      )
      .leftJoin("Users.UserTbl as a", "a.UserUID", "t.AssignedToUID")
      .where({ "t.TodoUID": todoUID, "t.OrgUID": orgUID, "t.IsDeleted": 0 })
      .first();
    return (row as Row | undefined) ?? null;
  }

  async insert(trx: Knex.Transaction, row: Row): Promise<number> {
    const [id] = await trx(TABLE).insert(row);
    return id;
  }

  async update(trx: Knex.Transaction, orgUID: number, todoUID: number, row: Row): Promise<void> {
    await trx(TABLE).where({ TodoUID: todoUID, OrgUID: orgUID, IsDeleted: 0 }).update(row);
  }

  async softDelete(trx: Knex.Transaction, orgUID: number, todoUID: number, userUID: number): Promise<void> {
    await trx(TABLE).where({ TodoUID: todoUID, OrgUID: orgUID, IsDeleted: 0 }).update({ IsDeleted: 1, UpdatedBy: userUID });
  }
}
