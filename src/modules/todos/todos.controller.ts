import { Controller, Get, Query, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { OrgContextDto } from "../../core/dto/org-context.dto";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { postInt } from "../../core/utils/form-values";
import { TodosService } from "./todos.service";

export class TodoDetailQueryDto extends OrgContextDto {
  @ApiProperty({ type: Number, description: "TodoUID to fetch" }) @Allow() todoUID?: string | number;
}

@ApiTags("Todos")
@ApiBearerAuth()
@UseGuards(CiJwtGuard)
@UseFilters(CiExceptionFilter)
@Controller("api/todos")
export class TodosController {
  constructor(private readonly todos: TodosService) {}

  @Get("getDetail")
  @ApiOperation({ summary: "Single task detail (Todo) by TodoUID" })
  async getDetail(@Query() dto: TodoDetailQueryDto) {
    return ciSuccess(await this.todos.getDetail(dto.orgId, postInt(dto, "todoUID")));
  }
}
