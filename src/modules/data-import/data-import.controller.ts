import { Allow, IsArray, IsObject, IsOptional, IsString } from "class-validator";
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req, UploadedFiles, UseFilters, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiConsumes, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { Type } from "class-transformer";
import { CiJwtGuard } from "../../common/guards/ci-jwt.guard";
import { OrgUserBranchContextDto, OrgUserContextDto } from "../../core/dto/write-context.dto";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { writeContext } from "../../core/request/write-context";
import { AcceptFiles, FileFields, filesOf } from "../products/product-files";
import { DataImportService } from "./data-import.service";

class UploadImportDto extends OrgUserBranchContextDto {
  @ApiProperty({ type: "string", format: "binary", description: "CSV file (max 5 MB)" }) file?: unknown;
  @ApiPropertyOptional({ enum: ["customers", "vendors", "products"] }) @Allow() module?: string;
}

class ValidateImportDto extends OrgUserBranchContextDto {
  @ApiProperty({ type: "array", items: { type: "array", items: { type: "string" } } }) @IsArray() rows!: string[][];
  @ApiProperty({ type: [String] })  @IsArray() headers!: string[];
  @ApiProperty() @IsObject()         mapping!: Record<string, string>;
  @ApiProperty({ enum: ["customers", "vendors", "products"] }) @IsString() module!: string;
}

class ProcessImportDto extends OrgUserBranchContextDto {
  @ApiProperty({ type: "array", items: { type: "array", items: { type: "string" } } }) @IsArray() rows!: string[][];
  @ApiProperty({ type: [String] })  @IsArray() headers!: string[];
  @ApiProperty() @IsObject()         mapping!: Record<string, string>;
  @ApiProperty({ enum: ["customers", "vendors", "products"] }) @IsString() module!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() fileName?: string;
  @ApiPropertyOptional({ enum: ["skip", "update"], default: "skip" }) @IsOptional() @IsString() dupAction?: string;
}

@ApiTags("Data Import")
@ApiBearerAuth()
@UseGuards(CiJwtGuard)
@UseFilters(CiExceptionFilter)
@Controller("api/data-import")
export class DataImportController {
  constructor(private readonly svc: DataImportService) {}

  /** Parse a CSV file → headers, preview (5 rows), all rows. No DB write. */
  @Post("upload")
  @HttpCode(HttpStatus.OK)
  @AcceptFiles("file")
  @ApiConsumes("multipart/form-data")
  async upload(@Body() dto: UploadImportDto, @UploadedFiles() files: FileFields) {
    const file = filesOf(files, "file")[0];
    if (!file) return ciSuccess({ Error: true, Message: "No file uploaded." });

    const allowed = ["customers", "vendors", "products"];
    const module  = String(dto.module ?? "");
    if (!allowed.includes(module)) return ciSuccess({ Error: true, Message: "Invalid module." });

    if (file.size > 5 * 1024 * 1024) return ciSuccess({ Error: true, Message: "File is too large. Maximum 5 MB allowed." });
    if (!file.originalname.toLowerCase().endsWith(".csv")) return ciSuccess({ Error: true, Message: "Only CSV files are allowed." });

    const parsed = this.svc.parseUpload(file.buffer);
    return ciSuccess({ Error: false, ...parsed, TotalRows: parsed.totalRows });
  }

  /** Validate column mapping and return per-row errors. No DB write. */
  @Post("validate")
  @HttpCode(HttpStatus.OK)
  async validate(@Body() dto: ValidateImportDto, @Req() req: Request) {
    const errors = this.svc.validate(dto.rows, dto.headers, dto.mapping, dto.module);
    return ciSuccess({
      Error:      false,
      ErrorCount: errors.length,
      Errors:     errors,
      TotalRows:  dto.rows.length,
    });
  }

  /** Run import, write results to ImportJobsTbl, return counts. */
  @Post("process")
  @HttpCode(HttpStatus.OK)
  async process(@Body() dto: ProcessImportDto, @Req() req: Request) {
    const ctx    = writeContext(dto, req);
    const result = await this.svc.process(
      dto.rows,
      dto.headers,
      dto.mapping,
      dto.module,
      dto.fileName ?? "import.csv",
      dto.dupAction === "update" ? "update" : "skip",
      ctx,
    );
    return ciSuccess({ Error: false, Success: result.success, Skipped: result.skipped, Errors: result.errors });
  }

  /** Return last 50 import jobs for the org. */
  @Get("history")
  async history(@Query() dto: OrgUserContextDto) {
    const data = await this.svc.getHistory(dto.orgId);
    return ciSuccess({ Error: false, Data: data });
  }
}
