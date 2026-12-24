import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ErpSession } from "../../auth/decorators/erp-session.decorator";
import { ErpSessionGuard } from "../../auth/guards/erp-session.guard";
import { ErpSessionContext } from "../../auth/interfaces/erp-session.interface";
import { NotificationService } from "../../libraries/notification/notification.service";
import { toInt } from "../../common/utils/php-compat";

@ApiTags("Notifications")
@ApiBearerAuth()
@UseGuards(ErpSessionGuard)
@Controller("api/notifications")
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get("count")
  @ApiOperation({ summary: "Unread notification count for the current user" })
  async count(@ErpSession() session: ErpSessionContext) {
    const orgUID  = toInt(session.data.Org.OrgUID);
    const userUID = toInt(session.data.User.UserUID);
    const count = await this.notifications.getUnreadCount(orgUID, userUID);
    return { count };
  }

  @Get()
  @ApiOperation({ summary: "List notifications — ?limit=10 (dropdown) or ?limit=200 (full page); Super Admin can pass ?userId= to filter" })
  async list(
    @ErpSession() session: ErpSessionContext,
    @Query("limit") limitStr?: string,
    @Query("userId") userIdStr?: string
  ) {
    const orgUID       = toInt(session.data.Org.OrgUID);
    const myUID        = toInt(session.data.User.UserUID);
    const isSuperAdmin = session.data.User.RoleName === "Super Admin";
    const limit        = Math.min(Math.max(toInt(limitStr ?? "10"), 1), 200);

    /* Super Admin: null = all org notifications; specific userId = that user only.
       Regular user: always scoped to their own UID regardless of query param. */
    let filterUID: number | null;
    if (isSuperAdmin) {
      const requested = userIdStr ? toInt(userIdStr) : 0;
      filterUID = requested > 0 ? requested : null;
    } else {
      filterUID = myUID;
    }

    const items = await this.notifications.getList(orgUID, filterUID, limit);
    return { items };
  }

  @Post(":id/read")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Mark a single notification as read" })
  async markRead(
    @ErpSession() session: ErpSessionContext,
    @Param("id", ParseIntPipe) id: number
  ) {
    const orgUID  = toInt(session.data.Org.OrgUID);
    const userUID = toInt(session.data.User.UserUID);
    await this.notifications.markAsRead(orgUID, userUID, id);
    return { ok: true };
  }

  @Post("read-all")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Mark all notifications as read; Super Admin can pass ?userId= to scope to one user" })
  async markAllRead(@ErpSession() session: ErpSessionContext, @Query("userId") userIdStr?: string) {
    const orgUID       = toInt(session.data.Org.OrgUID);
    const myUID        = toInt(session.data.User.UserUID);
    const isSuperAdmin = session.data.User.RoleName === "Super Admin";

    let filterUID: number;
    if (isSuperAdmin) {
      const requested = userIdStr ? toInt(userIdStr) : 0;
      filterUID = requested > 0 ? requested : myUID;
    } else {
      filterUID = myUID;
    }

    await this.notifications.markAllAsRead(orgUID, filterUID);
    return { ok: true };
  }
}
