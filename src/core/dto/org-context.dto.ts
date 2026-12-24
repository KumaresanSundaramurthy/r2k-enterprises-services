import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

// Every CI3-called endpoint is scoped to one organisation, sent by the caller.
export class OrgContextDto {
  @ApiProperty({ type: Number, example: 1, description: "OrgUID" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  orgId!: number;
}

export class OrgLangContextDto extends OrgContextDto {}

// Paged lists whose page size defaults to the organisation's RowLimit setting.
export class OrgPagedListDto extends OrgLangContextDto {
  @ApiPropertyOptional({ description: "Rows per page; defaults to the organisation's RowLimit setting" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  RowLimit?: number;
}
