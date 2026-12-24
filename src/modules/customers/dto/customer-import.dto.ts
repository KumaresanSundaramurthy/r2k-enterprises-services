import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Allow, IsArray, IsString } from "class-validator";
import { OrgUserBranchContextDto } from "../../../core/dto/write-context.dto";

export class CustomerImportRowDto {
  @ApiProperty() @Allow() CustomerName!: string;
  @ApiPropertyOptional() @Allow() Mobile?: string;
  @ApiPropertyOptional() @Allow() Email?: string;
  @ApiPropertyOptional() @Allow() GSTIN?: string;
  @ApiPropertyOptional() @Allow() CustomerType?: string;
  @ApiPropertyOptional() @Allow() BillingAddress?: string;
  @ApiPropertyOptional() @Allow() City?: string;
  @ApiPropertyOptional() @Allow() State?: string;
  @ApiPropertyOptional() @Allow() Pincode?: string;
  @ApiPropertyOptional() @Allow() OpeningBalance?: string;
  @ApiPropertyOptional() @Allow() OpeningBalanceType?: string;
}

export class CustomerBulkImportDto extends OrgUserBranchContextDto {
  @ApiProperty({ type: [CustomerImportRowDto] })
  @IsArray()
  rows!: CustomerImportRowDto[];

  @ApiPropertyOptional({ enum: ["skip", "update"], default: "skip" })
  @IsString()
  @Allow()
  duplicateAction?: string;

  @ApiPropertyOptional({ description: "ImportJobUID from ImportJobsTbl — links imported rows to the job" })
  @Allow()
  importJobUID?: number;
}
