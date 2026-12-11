import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../../core/database/database.service";
import { CiValidationError } from "../../core/response/ci-response";
import { TodoFilter, TodosRepository } from "./todos.repository";

type Row = Record<string, unknown>;

const VALID_STATUSES  = ["Open", "InProgress", "OnHold", "Completed", "Cancelled"];
const VALID_PRIORITIES = ["Low", "Medium", "High", "Urgent"];

@Injectable()
export class TodosService {
  constructor(private readonly repo: TodosRepository, private readonly db: DatabaseService) {}

  async getDetail(orgUID: number, todoUID: number): Promise<{ Todo: Row }> {
    if (todoUID <= 0) throw new CiValidationError("Invalid task.");
    const todo = await this.repo.getById(orgUID, todoUID);
    if (!todo) throw new CiValidationError("Task not found.");
    return { Todo: todo };
  }

  async getPageDetails(orgUID: number, userUID: number, page: number, limit: number, filter: TodoFilter): Promise<{ Data: Row[]; TotalCount: number }> {
    const offset = (page - 1) * limit;
    const [rows, total] = await Promise.all([
      this.repo.list(orgUID, userUID, filter, limit, offset),
      this.repo.count(orgUID, userUID, filter),
    ]);
    return { Data: rows, TotalCount: total };
  }

  async getStats(orgUID: number, userUID: number): Promise<Row> {
    return this.repo.stats(orgUID, userUID);
  }

  async getPageData(orgUID: number): Promise<{ UserList: Row[] }> {
    return { UserList: await this.repo.users(orgUID) };
  }

  async save(orgUID: number, userUID: number, body: Row): Promise<{ TodoUID: number }> {
    const todoUID = Number(body.TodoUID ?? 0);
    const title   = String(body.Title ?? "").trim();
    if (!title) throw new CiValidationError("Title is required.");

    const status   = String(body.Status   ?? "Open");
    const priority = String(body.Priority ?? "Medium");
    if (!VALID_STATUSES.includes(status))    throw new CiValidationError("Invalid status.");
    if (!VALID_PRIORITIES.includes(priority)) throw new CiValidationError("Invalid priority.");

    const row: Row = {
      OrgUID:        orgUID,
      Title:         title,
      Description:   body.Description ?? null,
      Priority:      priority,
      Status:        status,
      DueDate:       body.DueDate || null,
      AssignedToUID: body.AssignedToUID ? Number(body.AssignedToUID) : userUID,
      RefType:       body.RefType  ?? null,
      RefUID:        body.RefUID   ? Number(body.RefUID) : null,
      RefLabel:      body.RefLabel ?? null,
      IsPrivate:     body.IsPrivate ? 1 : 0,
    };

    if (todoUID > 0) {
      const existing = await this.repo.getById(orgUID, todoUID);
      if (!existing) throw new CiValidationError("Task not found.");
    }

    const resultUID = await this.db.write.transaction(async (trx) => {
      if (todoUID > 0) {
        await this.repo.update(trx, orgUID, todoUID, { ...row, UpdatedBy: userUID });
        return todoUID;
      }
      row.IsActive     = 1;
      row.IsDeleted    = 0;
      row.CreatedByUID = userUID;
      row.CreatedBy    = userUID;
      row.UpdatedBy    = userUID;
      return this.repo.insert(trx, row);
    });

    return { TodoUID: resultUID };
  }

  async changeStatus(orgUID: number, userUID: number, todoUID: number, status: string): Promise<void> {
    if (todoUID <= 0)                        throw new CiValidationError("Invalid task.");
    if (!VALID_STATUSES.includes(status))    throw new CiValidationError("Invalid status.");
    const existing = await this.repo.getById(orgUID, todoUID);
    if (!existing)                           throw new CiValidationError("Task not found.");

    await this.db.write.transaction((trx) =>
      this.repo.update(trx, orgUID, todoUID, { Status: status, UpdatedBy: userUID }),
    );
  }

  async delete(orgUID: number, userUID: number, todoUID: number): Promise<void> {
    if (todoUID <= 0) throw new CiValidationError("Invalid task.");
    const existing = await this.repo.getById(orgUID, todoUID);
    if (!existing)   throw new CiValidationError("Task not found.");

    await this.db.write.transaction((trx) =>
      this.repo.softDelete(trx, orgUID, todoUID, userUID),
    );
  }
}
