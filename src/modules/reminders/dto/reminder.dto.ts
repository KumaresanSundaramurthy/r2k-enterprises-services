import { IsBoolean, IsInt, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateReminderDto {
  @ApiProperty() @IsString() @MaxLength(100) RuleName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() TriggerType?: string;
  @ApiProperty() @IsInt() DayOffset: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailSubject?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() MailBody?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) MailFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailCC?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailBCC?: string;
}

export class UpdateReminderDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) RuleName?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() DayOffset?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() IsEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailSubject?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() MailBody?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) MailFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailCC?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailBCC?: string;
}

export class PreviewReminderDto {
  @ApiProperty() @IsInt() ReminderRuleUID: number;
  @ApiProperty() @IsInt() TransUID: number;
}

export class SendManualReminderDto {
  @ApiProperty() @IsInt() ReminderRuleUID: number;
  @ApiProperty() @IsInt() TransUID: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() CustomerUID?: number;
  /* Comma-separated — may include extra recipients added by the user */
  @ApiProperty() @IsString() @MaxLength(500) ToEmail: string;
  @ApiProperty() @IsString() @MaxLength(200) ToName: string;
  @ApiProperty() @IsString() @MaxLength(500) MailSubject: string;
  @ApiProperty() @IsString() MailBody: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) MailFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailCC?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) MailBCC?: string;
}
