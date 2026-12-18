import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

const TABLE = "Security.NotificationsTbl";

export interface CreateNotificationRow {
  OrgUID: number;
  UserUID: number;
  Title: string;
  Body?: string | null;
  EntityType?: string | null;
  EntityUID?: number | null;
  CreatedBy?: number | null;
}

@Injectable()
export class NotificationRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  async create(row: CreateNotificationRow): Promise<number> {
    const [id] = await this.writer()(TABLE).insert(row);
    return Number(id);
  }

  async getUnreadCount(orgUID: number, userUID: number): Promise<number> {
    const row = await this.read(TABLE)
      .where({ OrgUID: orgUID, UserUID: userUID, IsRead: 0 })
      .count("NotificationUID as cnt")
      .first();
    return Number(row?.cnt ?? 0);
  }

  async getList(orgUID: number, userUID: number | null, limit = 20): Promise<Record<string, unknown>[]> {
    const q = this.read(TABLE)
      .select(
        "NotificationUID", "UserUID", "Title", "Body", "EntityType", "EntityUID", "IsRead",
        this.read.raw("UNIX_TIMESTAMP(CreatedOn) AS CreatedOn")
      )
      .where("OrgUID", orgUID)
      .orderBy("CreatedOn", "desc")
      .limit(limit);
    if (userUID !== null) q.andWhere("UserUID", userUID);
    return q;
  }

  async markAsRead(orgUID: number, userUID: number, notificationUID: number): Promise<void> {
    await this.writer()(TABLE).where({ NotificationUID: notificationUID, OrgUID: orgUID, UserUID: userUID }).update({ IsRead: 1 });
  }

  async markAllAsRead(orgUID: number, userUID: number): Promise<void> {
    await this.writer()(TABLE).where({ OrgUID: orgUID, UserUID: userUID, IsRead: 0 }).update({ IsRead: 1 });
  }
}
