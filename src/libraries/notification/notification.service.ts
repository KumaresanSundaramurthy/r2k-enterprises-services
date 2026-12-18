import { Injectable } from "@nestjs/common";
import { NotificationRepository } from "./notification.repository";

@Injectable()
export class NotificationService {
  constructor(private readonly repo: NotificationRepository) {}

  /**
   * @param orgUID - Organisation UID
   * @param userUID - Target user UID
   * @param title - Short notification title
   * @param body - Optional long text
   * @param entityType - Optional domain label (e.g. 'password', 'role')
   * @param entityUID - Optional related record UID
   * @param createdBy - Optional actor UID (null for system)
   * @returns Inserted NotificationUID
   */
  async notify(
    orgUID: number,
    userUID: number,
    title: string,
    body?: string | null,
    entityType?: string | null,
    entityUID?: number | null,
    createdBy?: number | null
  ): Promise<number> {
    return this.repo.create({ OrgUID: orgUID, UserUID: userUID, Title: title, Body: body, EntityType: entityType, EntityUID: entityUID, CreatedBy: createdBy });
  }

  /**
   * @param orgUID - Organisation UID
   * @param userUID - User UID
   * @returns Count of unread notifications
   */
  async getUnreadCount(orgUID: number, userUID: number): Promise<number> {
    return this.repo.getUnreadCount(orgUID, userUID);
  }

  /**
   * @param orgUID - Organisation UID
   * @param userUID - User UID
   * @param limit - Max rows to return (default 20)
   * @returns List of recent notifications
   */
  async getList(orgUID: number, userUID: number | null, limit = 20): Promise<Record<string, unknown>[]> {
    return this.repo.getList(orgUID, userUID, limit);
  }

  /**
   * @param orgUID - Organisation UID
   * @param userUID - User UID
   * @param notificationUID - Notification to mark read
   * @returns void
   */
  async markAsRead(orgUID: number, userUID: number, notificationUID: number): Promise<void> {
    return this.repo.markAsRead(orgUID, userUID, notificationUID);
  }

  /**
   * @param orgUID - Organisation UID
   * @param userUID - User UID
   * @returns void
   */
  async markAllAsRead(orgUID: number, userUID: number): Promise<void> {
    return this.repo.markAllAsRead(orgUID, userUID);
  }
}
