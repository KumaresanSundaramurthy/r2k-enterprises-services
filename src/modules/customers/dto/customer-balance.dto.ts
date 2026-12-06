import { ApiPropertyOptional } from "@nestjs/swagger";
import { Allow } from "class-validator";
import { OrgLangContextDto } from "../../../core/dto/org-context.dto";

// getCustomerStatementTab — dates YYYY-MM-DD, default the current month
export class CustomerStatementDto extends OrgLangContextDto {
  @ApiPropertyOptional({ type: Number }) @Allow() CustomerUID?: string | number;
  @ApiPropertyOptional({ example: "2026-10-01" }) @Allow() FromDate?: string;
  @ApiPropertyOptional({ example: "2026-10-31" }) @Allow() ToDate?: string;
}
