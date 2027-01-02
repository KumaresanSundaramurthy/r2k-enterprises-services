import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ErpSessionGuard } from "../../auth/guards/erp-session.guard";
import { UpstashService } from "../../common/redis/upstash.service";
import { isCommand, isPublicRead } from "./cache-gateway.policy";
import { requestedCommands } from "./cache-gateway.request";

// Public location lists need no sign-in; everything else needs a valid ERP session.
@Injectable()
export class CacheGatewayGuard implements CanActivate {
  constructor(
    private readonly session: ErpSessionGuard,
    private readonly upstash: UpstashService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const commands = requestedCommands(context.switchToHttp().getRequest());
    const allPublic = commands.length > 0 && commands.every((c) => isCommand(c) && isPublicRead(c, this.upstash));
    return allPublic ? true : this.session.canActivate(context);
  }
}
