import { BadRequestException, Controller, ForbiddenException, Get, Header, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ErpRequest } from "../../auth/guards/erp-session.guard";
import { UpstashService } from "../../common/redis/upstash.service";
import { CacheGatewayGuard } from "./cache-gateway.guard";
import { isAllowedForSession, isCommand, isPublicRead, MAX_PIPELINE_COMMANDS } from "./cache-gateway.policy";
import { requestedCommands } from "./cache-gateway.request";

/**
 * Browser access to the Upstash cache. It answers in Upstash's REST shape ({ result }),
 * so pages call it the way they called Upstash, while the Upstash token stays on the server.
 */
@ApiTags("Cache gateway")
@ApiBearerAuth()
@UseGuards(CacheGatewayGuard)
@Controller("api/cache")
export class CacheGatewayController {
  constructor(private readonly upstash: UpstashService) {}

  @Post()
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "One command, e.g. [\"GET\",\"key\"]" })
  command(@Req() req: ErpRequest): Promise<unknown> {
    const [command] = this.authorised(req);
    return this.upstash.proxy("", command);
  }

  @Post("pipeline")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  pipeline(@Req() req: ErpRequest): Promise<unknown> {
    return this.upstash.proxy("/pipeline", this.authorised(req));
  }

  @Get("get/:key")
  @Header("Cache-Control", "no-store")
  get(@Req() req: ErpRequest): Promise<unknown> {
    return this.command(req);
  }

  @Get("hgetall/:key")
  @Header("Cache-Control", "no-store")
  hgetall(@Req() req: ErpRequest): Promise<unknown> {
    return this.command(req);
  }

  @Get("hget/:key/:field")
  @Header("Cache-Control", "no-store")
  hget(@Req() req: ErpRequest): Promise<unknown> {
    return this.command(req);
  }

  // Every command must be well formed and allowed for this caller, or the whole request is refused.
  private authorised(req: ErpRequest): string[][] {
    const commands = requestedCommands(req);
    if (commands.length === 0 || commands.length > MAX_PIPELINE_COMMANDS || !commands.every(isCommand)) {
      throw new BadRequestException("Invalid cache command.");
    }

    const orgToken = req.erpSession?.data.Org?.OrgToken ?? "";
    const allowed = commands.every((command) =>
      req.erpSession ? isAllowedForSession(command, this.upstash, orgToken) : isPublicRead(command, this.upstash)
    );
    if (!allowed) throw new ForbiddenException("This cache key is not available.");
    return commands;
  }
}
