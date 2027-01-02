import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req, UseFilters } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request } from "express";
import { CiExceptionFilter } from "../../core/response/ci-exception.filter";
import { ciSuccess } from "../../core/response/ci-response";
import { AppSignupSendOtpDto, AppSignupVerifyOtpDto } from "../dto/app-signup.dto";
import { AppSignupService } from "../services/app-signup.service";
import { getRequestMeta } from "../utils/device-info";

// Public (the mobile app holds no server token) — every write is rate limited in the service
@ApiTags("Signup — Mobile app")
@UseFilters(CiExceptionFilter)
@Controller("api/auth/app-signup")
export class AppSignupController {
  constructor(private readonly appSignup: AppSignupService) {}

  @Get("form-data")
  @ApiOperation({ summary: "States, timezones and free plans for the app signup form" })
  async formData() {
    return ciSuccess(await this.appSignup.formData());
  }

  @Get("check")
  @ApiOperation({ summary: "Is the email / mobile / username / gstin free? {available}" })
  async check(@Query("field") field: string, @Query("value") value: string, @Req() req: Request) {
    return ciSuccess(await this.appSignup.checkAvailability(String(field ?? ""), String(value ?? ""), getRequestMeta(req)));
  }

  @Post("send-otp")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Email a 6-digit signup code" })
  async sendOtp(@Body() dto: AppSignupSendOtpDto, @Req() req: Request) {
    return ciSuccess(await this.appSignup.sendOtp(dto.email, getRequestMeta(req)));
  }

  @Post("verify-otp")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Verify the code and get a verifyToken for register" })
  async verifyOtp(@Body() dto: AppSignupVerifyOtpDto) {
    return ciSuccess(await this.appSignup.verifyOtp(dto.email, dto.otp));
  }

  @Post("register")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Create the organisation and admin user, returns the session token" })
  async register(@Body() body: Record<string, unknown>, @Req() req: Request) {
    return ciSuccess(await this.appSignup.register(body ?? {}, getRequestMeta(req)));
  }
}
