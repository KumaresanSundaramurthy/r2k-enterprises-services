/* TEMP: This entire file is a temporary bridge until role-module-actions are stored in Redis at login.
 * To clean up: delete this file, remove PageActionsTempController from roles.module.ts,
 * and delete the pageActionsMap() method from roles.repository.ts. */

import { Controller, Get, Query, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiExcludeEndpoint } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { OrgContextDto } from "../../core/dto/org-context.dto";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { postInt } from "../../core/utils/form-values";
import { RolesRepository } from "./roles.repository";

class PageActionsQueryDto extends OrgContextDto {
  @Allow() RoleUID?: string | number;
  @Allow() ControllerName?: string;
}

/**
 * Temporary controller — returns a flat {ActionCode: IsEnabled} map for a page's module.
 * Used by CI3 controllers to show/hide action buttons based on the current user's role.
 * Replace with a Redis cache read when role-module-actions are stored at login time.
 */
@ApiBearerAuth()
@UseGuards(CiJwtGuard)
@UseFilters(CiExceptionFilter)
@Controller("api/roles")
export class PageActionsTempController {
  constructor(private readonly repo: RolesRepository) {}

  /**
   * Returns a flat map of ActionCode → IsEnabled (0 or 1) for the specified controller's module.
   * Empty object {} when the module has no configured actions (all actions permitted by default).
   * @param dto.orgId          OrgUID
   * @param dto.RoleUID        The role to check actions for
   * @param dto.ControllerName CI3 controller name matching ModuleTbl.ControllerName (e.g. 'customers')
   */
  @Get("getPageActions")
  @ApiExcludeEndpoint()
  async getPageActions(@Query() dto: PageActionsQueryDto) {
    const actionsMap = await this.repo.pageActionsMap(
      postInt(dto, "RoleUID"),
      dto.orgId,
      String(dto.ControllerName ?? "").trim()
    );
    return ciSuccess({ Data: actionsMap });
  }
}
