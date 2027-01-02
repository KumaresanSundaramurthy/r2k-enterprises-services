import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested, Matches } from "class-validator";
import { CATEGORIES, MAX_FILES, PRIORITIES, STATUSES, TicketPriority, TicketStatus } from "./support.constants";

const trim = ({ value }: { value: unknown }): unknown => (typeof value === "string" ? value.trim() : value);

export class FileRequestDto {
  @IsString() @IsNotEmpty() @MaxLength(255) fileName: string;
  @IsString() @MaxLength(120) fileType: string;
  @Type(() => Number) @IsInt() @Min(1) fileSize: number;
}

export class PresignDto {
  @IsArray() @ArrayMaxSize(MAX_FILES) @ValidateNested({ each: true }) @Type(() => FileRequestDto) Files: FileRequestDto[];
}

export class AdminPresignDto extends PresignDto {
  @Type(() => Number) @IsInt() TicketUID: number;
}

export class AttachmentRefDto {
  @IsString() @MaxLength(500) objectKey: string;
  @IsString() @IsNotEmpty() @MaxLength(255) fileName: string;
  // Sent by clients but not trusted: the stored type and size are read from the bucket
  @IsOptional() @IsString() fileType?: string;
  @IsOptional() fileSize?: number;
}

export class ListDto {
  @IsOptional() @IsIn(["All", ...STATUSES]) status?: string;
  @IsOptional() @Matches(new RegExp(`^(All|(${PRIORITIES.join("|")})(,(${PRIORITIES.join("|")}))*)$`)) priority?: string; // one or several, comma separated
  @IsOptional() @IsString() @MaxLength(2000) moduleKey?: string; // one or several, comma separated
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pageNo?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) rowLimit?: number;
}

export class CreateTicketDto {
  @IsOptional() @IsString() @MaxLength(64) ClientRequestId?: string;
  @IsOptional() @Type(() => Number) @IsInt() ParentTicketUID?: number;
  @IsOptional() @IsString() @MaxLength(64) ModuleKey?: string;
  @IsOptional() @IsIn(CATEGORIES) Category?: string;
  @IsOptional() @IsIn(PRIORITIES) Priority?: TicketPriority;
  @IsOptional() @IsIn(["Mobile", "Web"]) Source?: string;
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(200) Subject: string;
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(10000) Description: string;
  @IsOptional() @IsString() @MaxLength(5000) DiagnosticsJson?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FILES) @ValidateNested({ each: true }) @Type(() => AttachmentRefDto) Attachments?: AttachmentRefDto[];
}

export class ReplyDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(10000) Message: string;
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FILES) @ValidateNested({ each: true }) @Type(() => AttachmentRefDto) Attachments?: AttachmentRefDto[];
}

export class AdminReplyDto extends ReplyDto {
  @IsOptional() @Type(() => Number) @IsIn([0, 1]) IsInternalNote?: number;
}

export class StatusDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @IsIn(STATUSES) Status: TicketStatus;
}

export class RateDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(5) Rating: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) Comment?: string;
}

export class PublicRateDto {
  @IsString() @IsNotEmpty() token: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) comment?: string;
}

export class QueueDto extends ListDto {
  @IsOptional() @Type(() => Number) @IsInt() orgUID?: number;
  @IsOptional() @Type(() => Number) @IsInt() assignedTo?: number;
  @IsOptional() @IsIn(["0", "1"]) slaBreached?: string;
  @IsOptional() @IsIn(["0", "1"]) unassigned?: string;
}

export class AssignDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @Type(() => Number) @IsInt() @Min(1) AssignedToAgentUID: number;
  @IsString() @IsNotEmpty() @MaxLength(150) AssignedToName: string;
}

export class PriorityDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @IsIn(PRIORITIES) Priority: TicketPriority;
}

export class MergeDto {
  @Type(() => Number) @IsInt() TicketUID: number;
  @Type(() => Number) @IsInt() MergedIntoTicketUID: number;
}
