import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsNotEmpty, IsOptional, IsString, Length, ValidateIf } from "class-validator";

export class IdentifyDto {
  @ApiProperty({ example: "jane_doe", description: "Username or email address" })
  @IsString()
  @IsNotEmpty()
  identifier!: string;
}

export class SendOtpDto {
  @ApiProperty({ description: "loginToken from POST /api/auth/login/identify" })
  @IsString()
  @IsNotEmpty()
  loginToken!: string;
}

export class VerifyOtpDto {
  @ApiProperty({ description: "loginToken from POST /api/auth/login/identify" })
  @IsString()
  @IsNotEmpty()
  loginToken!: string;

  @ApiProperty({ example: "123456", description: "6-digit OTP sent to the user's email" })
  @IsString()
  @Length(6, 6)
  otp!: string;
}

export class LoginDto {
  @ApiPropertyOptional({ description: "Token from POST /api/auth/login/identify (two-step login)" })
  @IsOptional()
  @IsString()
  loginToken?: string;

  @ApiPropertyOptional({ example: "jane_doe", description: "Username or email — required when loginToken is not sent" })
  @ValidateIf((o: LoginDto) => !o.loginToken)
  @IsString()
  @IsNotEmpty()
  identifier?: string;

  @ApiProperty({ example: "Sup3rSecret!", format: "password" })
  @IsString()
  @IsNotEmpty()
  password!: string;
}
