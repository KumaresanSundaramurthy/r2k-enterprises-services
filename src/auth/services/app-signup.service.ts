import { Injectable } from "@nestjs/common";
import { randomBytes, randomInt } from "crypto";
import { CiValidationError } from "../../core/response/ci-response";
import { MailService } from "../../common/mail/mail.service";
import { UpstashService } from "../../common/redis/upstash.service";
import { toInt } from "../../common/utils/php-compat";
import { signupOtpEmail } from "../emails/auth-emails";
import { OrganisationRepository } from "../repositories/organisation.repository";
import { RequestMeta } from "../utils/device-info";
import { SignupService } from "./signup.service";
import { SubscriptionCheckService } from "./subscription-check.service";

const OTP_TTL = 600;
const OTP_COOLDOWN = 60;
const OTP_MAX_ATTEMPTS = 5;
const VERIFIED_TTL = 1800;
const HOUR = 3600;

// Only these reach SignupService — anything else the client sends is dropped
const FORM_FIELDS = [
  "OrgName", "BrandName", "ShortCode", "OrgMobile", "GSTIN", "StateCode", "StateName", "TimezoneUID",
  "AddrLine1", "AddrLine2", "AddrCity", "AddrPincode",
  "AdminFirstName", "AdminLastName", "AdminUsername", "AdminPassword", "ConfirmPassword",
];

/** Public signup for the mobile app: email OTP first, free plans only, then the same SignupService as the website. */
@Injectable()
export class AppSignupService {
  constructor(
    private readonly signup: SignupService,
    private readonly organisations: OrganisationRepository,
    private readonly upstash: UpstashService,
    private readonly mail: MailService,
    private readonly subscriptions: SubscriptionCheckService
  ) {}

  async formData() {
    const [states, timezones, plans] = await Promise.all([
      this.organisations.getIndianStates(),
      this.organisations.getTimezones(),
      this.freePlans(),
    ]);
    return { states, timezones, plans };
  }

  async checkAvailability(field: string, value: string, meta: RequestMeta): Promise<{ available: boolean }> {
    await this.limit(`check-${meta.ipAddress}`, 120);
    const checks: Record<string, (v: string) => Promise<boolean>> = {
      email: (v) => this.signup.isEmailTaken(v),
      mobile: (v) => this.signup.isMobileTaken(v),
      username: (v) => this.signup.isUsernameTaken(v),
      gstin: (v) => this.signup.isGstinTaken(v),
    };
    const clean = value.trim().toLowerCase();
    if (!clean) return { available: false };
    if (!checks[field]) throw new CiValidationError("Unknown field.");
    return { available: !(await checks[field](clean)) };
  }

  async sendOtp(rawEmail: string, meta: RequestMeta) {
    const email = rawEmail.trim().toLowerCase();
    await this.limit(`otp-ip-${meta.ipAddress}`, 10);

    if (await this.signup.isEmailTaken(email)) throw new CiValidationError("This email address is already registered.");

    const cooldown = await this.upstash.setIfAbsent(this.key("cooldown", email), "1", OTP_COOLDOWN);
    if (cooldown === "EXISTS") throw new CiValidationError("Please wait 60 seconds before requesting another code.");
    if (cooldown === "ERROR") throw new CiValidationError("Verification is unavailable right now. Please try again.");

    const otp = String(randomInt(100000, 1000000));
    await this.upstash.set(this.key("otp", email), otp, OTP_TTL);
    await this.upstash.del(this.key("attempts", email));

    const { subject, html } = signupOtpEmail(otp);
    await this.mail.send(email, email, subject, html);
    return { cooldown: OTP_COOLDOWN };
  }

  async verifyOtp(rawEmail: string, otp: string) {
    const email = rawEmail.trim().toLowerCase();
    const attempts = await this.upstash.incr(this.key("attempts", email), OTP_TTL);
    if (attempts === null || attempts > OTP_MAX_ATTEMPTS) {
      throw new CiValidationError("Too many attempts. Please request a new code.");
    }

    // Numeric values come back from Upstash as numbers
    const stored = await this.upstash.get(this.key("otp", email));
    if (stored === null) throw new CiValidationError("Code expired. Please request a new one.");
    if (String(stored) !== otp.trim()) throw new CiValidationError("Invalid code. Please check and try again.");
    await this.upstash.del(this.key("otp", email));

    const verifyToken = randomBytes(24).toString("hex");
    await this.upstash.set(this.key("verified", verifyToken), { email }, VERIFIED_TTL);
    return { verifyToken };
  }

  async register(body: Record<string, unknown>, meta: RequestMeta) {
    await this.limit(`register-${meta.ipAddress}`, 20);

    const tokenKey = this.key("verified", String(body.verifyToken ?? ""));
    const verified = await this.upstash.get<{ email: string }>(tokenKey);
    if (!verified?.email) throw new CiValidationError("Email verification expired. Please verify your email again.");

    const sectorPlanUID = toInt(body.SectorPlanUID);
    const isFree = (await this.freePlans()).some((p) => toInt(p.SectorPlanUID) === sectorPlanUID);
    if (!isFree) throw new CiValidationError("Please select a free plan.");

    const password = String(body.AdminPassword ?? "");
    if (password.length > 64 || ![/[A-Z]/, /[a-z]/, /\d/, /[^A-Za-z0-9]/].every((rule) => rule.test(password))) {
      throw new CiValidationError("Password needs an uppercase letter, a lowercase letter, a number and a special character.");
    }

    const lockKey = this.key("lock", verified.email);
    if ((await this.upstash.setIfAbsent(lockKey, "1", 120)) === "EXISTS") {
      throw new CiValidationError("Your account is already being created. Please wait.");
    }

    const form: Record<string, unknown> = { OrgEmail: verified.email, SectorPlanUID: sectorPlanUID, CountryCode: "+91" };
    for (const field of FORM_FIELDS) form[field] = body[field];

    try {
      const { token, expiresIn, nextStep } = await this.signup.doSignup(form, meta, true);
      await this.upstash.del(tokenKey);
      return { token, expiresIn, nextStep };
    } finally {
      await this.upstash.del(lockKey);
    }
  }

  // Active plans the website also offers, free ones only
  private async freePlans() {
    const plans = await this.subscriptions.getPublicPlans();
    return plans.filter((p) => Number(p.Price ?? 0) <= 0);
  }

  private key(type: string, id: string): string {
    return this.upstash.envKey(`app-signup-${type}-${id}`);
  }

  private async limit(bucket: string, maxPerHour: number): Promise<void> {
    const count = await this.upstash.incr(this.key("rate", bucket), HOUR);
    if (count !== null && count > maxPerHour) throw new CiValidationError("Too many requests. Please try again later.");
  }
}
