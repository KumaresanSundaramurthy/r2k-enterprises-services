import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { Response, Request } from "express";
import * as jwt from "jsonwebtoken";
import { notifyRequestError, notifyRequestValidation } from "../../libraries/telegram/notify-request-error";
import { RedisService } from "../../common/redis/redis.service";
import { CiFieldValidationError, CiValidationError, ciError } from "./ci-response";

/**
 * Turns every failure into CI3's format. Token problems keep HTTP 401 (the CI3 app handles them);
 * everything else is HTTP 200 with { Error: true, Message }, the way CI3 controllers answer AJAX calls.
 */
@Injectable()
@Catch()
export class CiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(CiExceptionFilter.name);

  constructor(private readonly redis: RedisService) {}

  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    const res = host.switchToHttp().getResponse<Response>();

    // Validation / user errors go to Telegram only when TELEGRAM_NOTIFY_LEVEL=all (the default)
    if (exception instanceof CiFieldValidationError) {
      notifyRequestValidation(host, exception.message);
      res.status(HttpStatus.OK).json({ ...ciError(exception.message), FieldErrors: exception.fieldErrors });
      return;
    }

    if (exception instanceof CiValidationError) {
      notifyRequestValidation(host, exception.message);
      res.status(HttpStatus.OK).json({ ...ciError(exception.message), ...exception.extra });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const message = this.messageOf(exception);
      // Expired / missing tokens are routine (the app refreshes them) and never alerted
      if (status === HttpStatus.UNAUTHORIZED) {
        /* Check whether the JWT expired due to subscription clamping — if so, 402 SubscriptionExpired */
        const { expired } = this._getSubExpiry(host);
        if (expired) {
          res.status(HttpStatus.PAYMENT_REQUIRED).json({ ...ciError(message), SubscriptionExpired: true });
          return;
        }
        res.status(status).json({ ...ciError(message), SessionExpired: true });
        return;
      }
      if (status === HttpStatus.PAYMENT_REQUIRED) {
        res.status(HttpStatus.PAYMENT_REQUIRED).json({ ...ciError(message), SubscriptionExpired: true });
        return;
      }
      // Server-side failures (e.g. Redis / a service unavailable) are always alerted; 4xx follow the level
      if (status >= HttpStatus.INTERNAL_SERVER_ERROR) notifyRequestError(host, exception);
      else notifyRequestValidation(host, message);
      res.status(HttpStatus.OK).json(ciError(message));
      return;
    }

    // Unexpected failures are logged in full and sent to Telegram (CI3 notifyError); the caller gets a safe
    // message instead of SQL/stack details.
    this.logger.error(exception instanceof Error ? exception.stack ?? exception.message : JSON.stringify(exception));
    notifyRequestError(host, exception);
    res.status(HttpStatus.OK).json(ciError("Something went wrong. Please try again."));
  }

  /* Decode the JWT (cookie or Authorization header) and check subEnd to detect subscription expiry. */
  private _getSubExpiry(host: ArgumentsHost): { expired: boolean } {
    try {
      const req = host.switchToHttp().getRequest<Request>();
      const cookieName = process.env.JWT_COOKIE_NAME ?? "";
      const cookieToken = (req.cookies as Record<string, string>)?.[cookieName] ?? "";
      const authHeader = (req.headers as Record<string, string>).authorization ?? "";
      const token = cookieToken || (authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "");
      if (!token) return { expired: false };
      const decoded = jwt.decode(token) as Record<string, unknown> | null;
      const subEnd = Number(decoded?.subEnd ?? 0);
      return { expired: subEnd > 0 && Math.floor(Date.now() / 1000) >= subEnd };
    } catch {
      return { expired: false };
    }
  }

  private messageOf(exception: HttpException): string {
    const body = exception.getResponse();
    if (typeof body === "string") return body;
    const message = (body as { message?: string | string[] }).message;
    return Array.isArray(message) ? message.join(", ") : message ?? exception.message;
  }
}
