import { Body, Controller, Get, Param, Post, Query, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from "@nestjs/swagger";
import { Allow, IsOptional } from "class-validator";
import { CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { OrgContextDto } from "../../core/dto/org-context.dto";
import { OrgUserContextDto } from "../../core/dto/write-context.dto";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { postInt, postString } from "../../core/utils/form-values";
import { TodoFilter } from "./todos.repository";
import { TodosService } from "./todos.service";

export class TodoDetailQueryDto extends OrgContextDto {
  @ApiProperty({ type: Number, description: "TodoUID to fetch" }) @Allow() todoUID?: string | number;
}

export class TodoListQueryDto extends OrgUserContextDto {
  @ApiProperty({ type: Number, required: false }) @IsOptional() @Allow() RowLimit?: string | number;
  @ApiProperty({ type: String, required: false, description: "JSON: {Tab,Priority,MyOnly,Search}" }) @IsOptional() @Allow() Filter?: string;
}

export class TodoMutationDto extends OrgUserContextDto {
  @ApiProperty({ type: Number, required: false }) @IsOptional() @Allow() TodoUID?:       string | number;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() Title?:         string;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() Description?:   string;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() Priority?:      string;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() Status?:        string;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() DueDate?:       string;
  @ApiProperty({ type: Number, required: false })  @IsOptional() @Allow() AssignedToUID?: string | number;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() RefType?:       string;
  @ApiProperty({ type: Number, required: false })  @IsOptional() @Allow() RefUID?:        string | number;
  @ApiProperty({ type: String, required: false })  @IsOptional() @Allow() RefLabel?:      string;
  @ApiProperty({ type: Boolean, required: false }) @IsOptional() @Allow() IsPrivate?:     string | boolean;
}

export class TodoStatusDto extends OrgUserContextDto {
  @ApiProperty({ type: Number }) @Allow() TodoUID?: string | number;
  @ApiProperty({ type: String }) @Allow() Status?:  string;
}

export class TodoDeleteDto extends OrgUserContextDto {
  @ApiProperty({ type: Number }) @Allow() TodoUID?: string | number;
}

@ApiTags("Todos")
@ApiBearerAuth()
@UseGuards(CiJwtGuard)
@UseFilters(CiExceptionFilter)
@Controller("api/todos")
export class TodosController {
  constructor(private readonly todos: TodosService) {}

  @Get("getDetail")
  @ApiOperation({ summary: "Single task detail by TodoUID" })
  async getDetail(@Query() dto: TodoDetailQueryDto) {
    return ciSuccess(await this.todos.getDetail(dto.orgId, postInt(dto, "todoUID")));
  }

  @Get("getPageDetails/:page")
  @ApiOperation({ summary: "Paginated todo list with tab/priority/search filters" })
  async getPageDetails(@Param("page") page: string, @Query() dto: TodoListQueryDto) {
    let parsed: Partial<TodoFilter> = {};
    try { parsed = JSON.parse(postString(dto, "Filter") ?? "{}"); } catch { /* ignore */ }
    const filter: TodoFilter = {
      Tab:      String(parsed.Tab      ?? "open"),
      Priority: String(parsed.Priority ?? ""),
      MyOnly:   parsed.MyOnly === true || parsed.MyOnly === ("true" as unknown),
      Search:   String(parsed.Search   ?? ""),
    };
    const limit  = postInt(dto, "RowLimit") || 20;
    const pageNo = Math.max(1, parseInt(page, 10) || 1);
    return ciSuccess({ Data: await this.todos.getPageDetails(dto.orgId, dto.userId, pageNo, limit, filter) });
  }

  @Get("getStats")
  @ApiOperation({ summary: "Active / overdue / today / completed counts for the current user" })
  async getStats(@Query() dto: OrgUserContextDto) {
    return ciSuccess({ Data: await this.todos.getStats(dto.orgId, dto.userId) });
  }

  @Get("getPageData")
  @ApiOperation({ summary: "Dropdown data: assignable users list" })
  async getPageData(@Query() dto: OrgContextDto) {
    return ciSuccess({ Data: await this.todos.getPageData(dto.orgId) });
  }

  @Post("save")
  @ApiOperation({ summary: "Create or update a todo task" })
  async save(@Body() dto: TodoMutationDto) {
    return ciSuccess(await this.todos.save(dto.orgId, dto.userId, dto as unknown as Record<string, unknown>));
  }

  @Post("changeStatus")
  @ApiOperation({ summary: "Change status of a todo task" })
  async changeStatus(@Body() dto: TodoStatusDto) {
    await this.todos.changeStatus(dto.orgId, dto.userId, postInt(dto, "TodoUID"), postString(dto, "Status") || "");
    return ciSuccess({ Message: "Status updated." });
  }

  @Post("delete")
  @ApiOperation({ summary: "Soft-delete a todo task" })
  async delete(@Body() dto: TodoDeleteDto) {
    await this.todos.delete(dto.orgId, dto.userId, postInt(dto, "TodoUID"));
    return ciSuccess({ Message: "Task deleted." });
  }
}
