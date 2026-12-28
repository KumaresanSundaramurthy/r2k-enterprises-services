import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { Request } from "express";
import { CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { OrgContextDto } from "../../core/dto/org-context.dto";
import { writeContext } from "../../core/request/write-context";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { AcceptForm } from "../products/product-files";
import { HrmsWriteDto } from "../hrms/hrms-common";
import { CostCenterService } from "./cost-center.service";

class CostCenterReportDto extends OrgContextDto {
  @Allow() from?: string;
  @Allow() to?: string;
}

class CostCenterFormDto extends HrmsWriteDto {
  @Allow() CostCenterUID?: string | number;
  @Allow() Name?: string;
  @Allow() Description?: string;
  @Allow() IsActive?: string | number;
  @Allow() SearchAllData?: string;
}

class CostCenterIdDto extends HrmsWriteDto {
  @Allow() CostCenterUID?: string | number;
  @Allow() SearchAllData?: string;
}

@ApiTags("Cost Centers")
@ApiBearerAuth()
@UseGuards(CiJwtGuard)
@UseFilters(CiExceptionFilter)
@Controller("api/cost-centers")
export class CostCenterController {
  constructor(private readonly svc: CostCenterService) {}

  @Get(["getPageDetails", "getPageDetails/:pageNo"])
  @ApiParam({ name: "pageNo", required: false })
  @ApiOperation({ summary: "Paginated list of cost centers" })
  async getPageDetails(
    @Param("pageNo") pageNo: string | undefined,
    @Query() dto: OrgContextDto & { RowLimit?: string; SearchAllData?: string; CurrentPage?: string },
  ) {
    const orgUID = Number(dto.orgId);
    const page   = Number(pageNo || (dto as any).CurrentPage || 1);
    const limit  = dto.RowLimit ? Number(dto.RowLimit) : undefined;
    const search = String((dto as any).SearchAllData ?? "");
    return ciSuccess(await this.svc.getPage(orgUID, page, limit, search));
  }

  @Get("getList")
  @ApiOperation({ summary: "Active cost centers for dropdowns" })
  async getList(@Query() dto: OrgContextDto) {
    return ciSuccess({ Data: await this.svc.getList(Number(dto.orgId)) });
  }

  @Get("getReport")
  @ApiOperation({ summary: "Cost Center P&L report: Income, Expenditure, Net per cost center for a date range" })
  async getReport(@Query() dto: CostCenterReportDto) {
    const today = new Date().toISOString().slice(0, 10);
    const from  = dto.from || `${new Date().getFullYear()}-01-01`;
    const to    = dto.to   || today;
    const rows  = await this.svc.getReport(Number(dto.orgId), from, to);
    return ciSuccess({ rows, from, to });
  }

  @Post("save")
  @HttpCode(HttpStatus.OK)
  @AcceptForm()
  @ApiOperation({ summary: "Create (CostCenterUID 0) or update a cost center" })
  async save(@Body() dto: CostCenterFormDto, @Req() req: Request) {
    return ciSuccess(await this.svc.save(writeContext(dto, req), { ...dto }));
  }

  @Post("toggle")
  @HttpCode(HttpStatus.OK)
  @AcceptForm()
  @ApiOperation({ summary: "Activate or deactivate a cost center" })
  async toggle(@Body() dto: CostCenterFormDto, @Req() req: Request) {
    return ciSuccess(await this.svc.toggle(writeContext(dto, req), { ...dto }));
  }

  @Post("setDefault")
  @HttpCode(HttpStatus.OK)
  @AcceptForm()
  @ApiOperation({ summary: "Mark one cost center as the default for the org" })
  async setDefault(@Body() dto: CostCenterIdDto, @Req() req: Request) {
    return ciSuccess(await this.svc.setDefault(writeContext(dto, req), { ...dto }));
  }

  @Post("delete")
  @HttpCode(HttpStatus.OK)
  @AcceptForm()
  @ApiOperation({ summary: "Soft-delete a cost center" })
  async delete(@Body() dto: CostCenterIdDto, @Req() req: Request) {
    return ciSuccess(await this.svc.delete(writeContext(dto, req), { ...dto }));
  }
}
