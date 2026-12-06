import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

type Row = Record<string, unknown>;

/** Todos (CI3 Todo_model): task records linked to org entities. */
@Injectable()
export class TodosRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  async getById(orgUID: number, todoUID: number): Promise<Row | null> {
    const row = await this.read("Task.TodoTbl as t")
      .select("t.*", this.read.raw("CONCAT(a.FirstName, ' ', a.LastName) AS ??", ["AssignedName"]), this.read.raw("CONCAT(c.FirstName, ' ', c.LastName) AS ??", ["CreatedByName"]))
      .leftJoin("Users.UserTbl as a", function () {
        this.on("a.UserUID", "t.AssignedToUID").andOnVal("a.IsDeleted", 0);
      })
      .leftJoin("Users.UserTbl as c", function () {
        this.on("c.UserUID", "t.CreatedByUID").andOnVal("c.IsDeleted", 0);
      })
      .where({ "t.TodoUID": todoUID, "t.OrgUID": orgUID, "t.IsDeleted": 0 })
      .first();
    return (row as Row | undefined) ?? null;
  }

}
