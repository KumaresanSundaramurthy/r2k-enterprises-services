import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { MailService } from "../../common/mail/mail.service";
import { UpstashService } from "../../common/redis/upstash.service";
import {
  hashPassword,
  isBcryptHash,
  parseDateTime,
  phpBool,
  resolveCdnUrl,
  toInt,
  verifyPassword,
} from "../../common/utils/php-compat";
import { ErpUserRow } from "../interfaces/erp-user.interface";
import { ErpUserRepository } from "../repositories/erp-user.repository";
import { OrganisationRepository } from "../repositories/organisation.repository";
import { SecurityRepository } from "../repositories/security.repository";
import { RequestMeta } from "../utils/device-info";
import { loginOtpEmail } from "../emails/auth-emails";
import { AuthTokenService } from "./auth-token.service";
import { SessionService } from "./session.service";
import { SubscriptionCheck, SubscriptionCheckService } from "./subscription-check.service";

export type LoginNextStep = "DASHBOARD" | "SUBSCRIBE" | "RENEW" | "ONBOARDING" | "FORCE_PASSWORD_CHANGE";

export interface LoginResult {
  nextStep: LoginNextStep;
  message?: string;
  token?: string;
  expiresIn?: number;
  changeToken?: string;
  user?: Record<string, unknown>;
  subscription?: Omit<SubscriptionCheck, "plan">;
  googleAccount?: { name: string; email: string; picture: string };
}

const STEP_TWO_TTL_SECONDS = 300;
const OTP_TTL_SECONDS = 300;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;
const FORCED_CHANGE_TTL_SECONDS = 900;
const PASSWORD_MAX_AGE_DAYS = 180;
const MAX_FAILURES_PER_IP = 10;
const IP_WINDOW_SECONDS = 900;
const MAX_FAILURES_PER_ACCOUNT = 5;

function formatExpiryDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

// Port of CI3's Login::validateUsername / doLoginForm and Oauth::_completeOAuthLogin.
import { readSupportEmail } from "../../modules/support/support.util";

@Injectable()
export class LoginService {
  private readonly logger = new Logger(LoginService.name);

  constructor(
    private readonly userRepository: ErpUserRepository,
    private readonly securityRepository: SecurityRepository,
    private readonly upstash: UpstashService,
    private readonly tokens: AuthTokenService,
    private readonly sessions: SessionService,
    private readonly subscriptions: SubscriptionCheckService,
    private readonly organisations: OrganisationRepository,
    private readonly mail: MailService
  ) {}

  // Login / forgot-password page settings (CI3 Login::_getDefaultOrgLogo + getDefaultOrgSettings)
  async loginConfig() {
    const [row, supportEmail] = await Promise.all([this.organisations.findDefaultLoginSettings(), readSupportEmail()]);
    return { orgLogo: row?.Logo ? resolveCdnUrl(row.Logo) : "", twoStepLogin: toInt(row?.TwoStepLogin) === 1, supportEmail };
  }

  // Step 1: confirm the account exists and is reachable — Google accounts are allowed through so the
  // user always reaches the password step; the provider check runs at the actual login call (Step 2).
  async identify(identifier: string) {
    const user = await this.userRepository.findStepOneUser(identifier.trim());
    if (!user) {
      throw new NotFoundException("User account not found.");
    }

    if (phpBool(user.IsLocked)) {
      throw new ForbiddenException("Account is locked. Contact your administrator.");
    }
    const expiry = parseDateTime(user.LoginExpiryDateTime);
    if (expiry && expiry.getTime() < Date.now()) {
      throw new ForbiddenException(`Your portal access expired on ${formatExpiryDate(expiry)}. Please contact your administrator.`);
    }
    if (!phpBool(user.IsEmailVerified)) {
      throw new ForbiddenException({
        message: "Your organisation email address has not been verified. Please check your inbox for the verification link.",
        needsEmailVerification: true,
        orgEmail: (user.OrgEmail ?? "").trim().toLowerCase(),
      });
    }

    const displayName = `${user.FirstName ?? ""} ${user.LastName ?? ""}`.trim() || user.UserName;
    /* Only send imageUrl when the user actually has an image stored; null tells the client to use the letter avatar */
    const imageUrl = user.Image ? resolveCdnUrl(user.Image) : null;
    const avatarLetter = displayName.charAt(0).toUpperCase();
    return {
      username: user.UserName,
      displayName,
      imageUrl,
      avatarLetter,
      loginToken: this.tokens.signShortLived({ purpose: "login_step2", uid: toInt(user.UserUID) }, STEP_TWO_TTL_SECONDS),
      loginTokenExpiresIn: STEP_TWO_TTL_SECONDS,
    };
  }

  // Step 2 (or single-step with identifier + password).
  async login(input: { loginToken?: string; identifier?: string; password: string }, meta: RequestMeta): Promise<LoginResult> {
    const ipKey = this.upstash.envKey(`login-fail-ip-${meta.ipAddress}`);
    const ipFailures = toInt(await this.upstash.get(ipKey));
    if (ipFailures >= MAX_FAILURES_PER_IP) {
      throw new HttpException(
        "Too many failed login attempts from your location. Please try again in 15 minutes.",
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    const user = await this.findLoginUser(input);
    if (!user) {
      await this.upstash.set(ipKey, ipFailures + 1, IP_WINDOW_SECONDS);
      throw new UnauthorizedException("Invalid username or password.");
    }

    if (phpBool(user.IsLocked)) {
      await this.auditFailure(user.UserName, "Account locked", meta);
      throw new ForbiddenException("Account is locked. Contact administrator.");
    }
    this.assertCanSignIn({
      isLocked: user.IsLocked,
      authProvider: user.AuthProvider,
      password: user.UserPassword,
      loginExpiry: user.LoginExpiryDateTime,
      orgEmailVerified: user.OrgIsEmailVerified,
      orgEmail: user.OrgEmail,
    });

    const userUID = toInt(user.UserUID);
    if (!(await verifyPassword(input.password, user.UserPassword))) {
      await this.auditFailure(user.UserName, "Invalid credentials", meta);
      await this.upstash.set(ipKey, ipFailures + 1, IP_WINDOW_SECONDS);
      const failures = await this.securityRepository.countRecentFailures(user.UserName).catch(() => 0);
      if (failures >= MAX_FAILURES_PER_ACCOUNT) {
        await this.userRepository.lock(userUID);
        await this.auditFailure(user.UserName, "Account locked - too many attempts", meta);
      }
      throw new UnauthorizedException("Incorrect password. Please try again.");
    }

    // Password expiry — force a change after 180 days (not for Google accounts)
    const changedOn = parseDateTime(user.PasswordChangedOn);
    if (changedOn && (user.AuthProvider ?? "local") !== "google") {
      const ageDays = (Date.now() - changedOn.getTime()) / (86400 * 1000);
      if (ageDays > PASSWORD_MAX_AGE_DAYS) {
        return {
          nextStep: "FORCE_PASSWORD_CHANGE",
          message: "Your password has expired. Please set a new password to continue.",
          changeToken: this.tokens.signShortLived(
            { purpose: "force_password_change", uid: userUID },
            FORCED_CHANGE_TTL_SECONDS
          ),
        };
      }
    }

    // Lazy migration — upgrade a legacy base64 password to bcrypt on first successful login
    if (!isBcryptHash(user.UserPassword ?? "")) {
      await this.userRepository.update(userUID, { Password: await hashPassword(input.password) });
    }

    const result = await this.completeLogin(user, "WEB", user.UserName, meta);
    await this.upstash.del(ipKey);
    return result;
  }

  // Step 2 OTP: generate, store and email a 6-digit one-time password.
  async sendLoginOtp(loginToken: string): Promise<{ message: string; cooldown: number }> {
    const claims = this.tokens.verifyShortLived(loginToken, "login_step2", "Session expired. Please start over.");
    const uid = claims.uid ?? 0;

    const cooldownKey = this.upstash.envKey(`login-otp-cooldown-${uid}`);
    if (await this.upstash.get(cooldownKey)) {
      throw new HttpException("Please wait 60 seconds before requesting another OTP.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const otp = String(100000 + Math.floor(Math.random() * 900000));
    const otpKey = this.upstash.envKey(`login-otp-${uid}`);
    await Promise.all([
      this.upstash.set(otpKey, otp, OTP_TTL_SECONDS),
      this.upstash.set(cooldownKey, "1", OTP_COOLDOWN_SECONDS),
      this.upstash.del(this.upstash.envKey(`login-otp-attempts-${uid}`)),
    ]);

    const user = await this.userRepository.findLoginUserByUID(uid);
    if (!user) throw new NotFoundException("User not found.");

    const firstName = String(user.UserFirstName ?? user.UserName ?? "");
    const email = String(user.UserEmailAddress ?? "");
    const { subject, html } = loginOtpEmail(firstName, otp);
    await this.mail.send(email, firstName, subject, html).catch((err: Error) => {
      this.logger.error(`OTP email to user ${uid} failed: ${err.message}`);
    });

    return { message: "OTP sent to your registered email.", cooldown: OTP_COOLDOWN_SECONDS };
  }

  // Step 2 OTP: verify the one-time password and complete the login.
  async verifyLoginOtp(loginToken: string, otp: string, meta: RequestMeta): Promise<LoginResult> {
    const claims = this.tokens.verifyShortLived(loginToken, "login_step2", "Session expired. Please start over.");
    const uid = claims.uid ?? 0;

    const otpKey = this.upstash.envKey(`login-otp-${uid}`);
    const stored = await this.upstash.get(otpKey);
    if (!stored) {
      throw new UnauthorizedException("OTP has expired. Please request a new one.");
    }
    const attempts = await this.upstash.incr(this.upstash.envKey(`login-otp-attempts-${uid}`), OTP_TTL_SECONDS);
    if (attempts === null || attempts > OTP_MAX_ATTEMPTS) {
      throw new HttpException("Too many attempts. Please request a new OTP.", HttpStatus.TOO_MANY_REQUESTS);
    }
    // Upstash returns an all-digit value as a number
    if (String(stored) !== otp.trim()) {
      throw new UnauthorizedException("Invalid OTP. Please check and try again.");
    }

    await this.upstash.del(otpKey);

    const user = await this.userRepository.findLoginUserByUID(uid);
    if (!user) throw new NotFoundException("User not found.");

    return this.completeLogin(user, "WEB_OTP", user.UserName, meta);
  }

  // Shared by password and social login: subscription check, session creation and next-step routing.
  async completeLogin(user: ErpUserRow, loginType: string, attemptedUsername: string, meta: RequestMeta, signupMode = false): Promise<LoginResult> {
    const userUID = toInt(user.UserUID);
    const subscription = await this.subscriptions.check(userUID);
    // Expired orgs are still allowed in so they can renew
    await this.subscriptions.logLoginAttempt(userUID, attemptedUsername, subscription.status, meta);

    const session = await this.sessions.createSession(user, loginType, attemptedUsername, meta, signupMode);

    let nextStep: LoginNextStep = "DASHBOARD";
    if (subscription.status === "PendingPayment") {
      nextStep = user.IsOnboardingComplete !== null && !phpBool(user.IsOnboardingComplete) ? "ONBOARDING" : "SUBSCRIBE";
    } else if (!subscription.isValid) {
      nextStep = "RENEW";
    }

    const { plan: _plan, ...subscriptionSummary } = subscription;
    return {
      nextStep,
      token: session.token,
      expiresIn: session.expiresIn,
      user: this.toUserSummary(user),
      subscription: subscriptionSummary,
    };
  }

  // Lockout, missing password, portal expiry and org email checks from Login::validateUsername.
  private assertCanSignIn(user: {
    isLocked: string | null;
    authProvider: string | null;
    password: string | null;
    loginExpiry: string | null;
    orgEmailVerified: string | null;
    orgEmail: string | null;
  }): void {
    if (phpBool(user.isLocked)) {
      throw new ForbiddenException("Account is locked. Contact your administrator.");
    }
    // Google sign-up accounts can also sign in with a password once one is set (through Forgot Password);
    // until then the user is told to set one instead of being sent to Google.
    if (!user.password) {
      throw new BadRequestException("This user has not set password, kindly use the forget password method to update the password.");
    }
    const expiry = parseDateTime(user.loginExpiry);
    if (expiry && expiry.getTime() < Date.now()) {
      throw new ForbiddenException(
        `Your portal access expired on ${formatExpiryDate(expiry)}. Please contact your administrator.`
      );
    }
    if (!phpBool(user.orgEmailVerified)) {
      throw new ForbiddenException({
        message:
          "Your organisation email address has not been verified. Please check your inbox for the verification link.",
        needsEmailVerification: true,
        orgEmail: (user.orgEmail ?? "").trim().toLowerCase(),
      });
    }
  }

  // Lockout and portal-expiry checks shared with social login (which skips the password and email checks).
  assertSocialSignInAllowed(user: ErpUserRow): void {
    if (phpBool(user.IsLocked)) {
      throw new ForbiddenException("Account is locked. Please contact your administrator.");
    }
    const expiry = parseDateTime(user.LoginExpiryDateTime);
    if (expiry && expiry.getTime() < Date.now()) {
      throw new ForbiddenException(
        `Your portal access expired on ${formatExpiryDate(expiry)}. Please contact your administrator.`
      );
    }
  }

  private async findLoginUser(input: { loginToken?: string; identifier?: string }): Promise<ErpUserRow | null> {
    if (input.loginToken) {
      const claims = this.tokens.verifyShortLived(
        input.loginToken,
        "login_step2",
        "Your sign-in step has expired. Please enter your username again."
      );
      return this.userRepository.findLoginUserByUID(claims.uid ?? 0);
    }
    const identifier = (input.identifier ?? "").trim();
    if (!identifier) {
      throw new BadRequestException("Please enter your username or email.");
    }
    const matches = await this.userRepository.findLoginUsersByIdentifier(identifier);
    return matches.length === 1 ? matches[0] : null;
  }

  private async auditFailure(username: string, reason: string, meta: RequestMeta): Promise<void> {
    await this.securityRepository
      .insertLoginAudit({
        userUID: null,
        orgUID: null,
        branchUID: null,
        status: "FAILED",
        attemptedUsername: username,
        failureReason: reason,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        device: meta.device,
      })
      .catch((err) => this.logger.error(`Login failure audit failed: ${(err as Error).message}`));
  }

  private toUserSummary(user: ErpUserRow): Record<string, unknown> {
    return {
      userUID: toInt(user.UserUID),
      userName: user.UserName,
      firstName: user.UserFirstName,
      lastName: user.UserLastName,
      email: user.UserEmailAddress,
      imageUrl: resolveCdnUrl(user.UserImage),
      roleUID: toInt(user.UserRoleUID),
      roleName: user.UserRoleName,
      orgUID: toInt(user.UserOrgUID),
      orgName: user.UserOrgBrandName || user.UserOrgName || "",
      branchUID: toInt(user.BranchUID),
      branchName: user.BranchName ?? "",
      uiLanguage: user.UILanguage ?? "en",
    };
  }
}
