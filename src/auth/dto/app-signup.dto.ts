import { ApiProperty } from "@nestjs/swagger";
import { IsEmail, IsString, Length } from "class-validator";

export class AppSignupSendOtpDto {
  @ApiProperty({ example: "owner@example.com" })
  @IsEmail({}, { message: "Please enter a valid email address." })
  email!: string;
}

export class AppSignupVerifyOtpDto extends AppSignupSendOtpDto {
  @ApiProperty({ example: "123456" })
  @IsString()
  @Length(6, 6, { message: "Enter the 6-digit code." })
  otp!: string;
}
