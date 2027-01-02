import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Request } from "express";
import * as jwt from "jsonwebtoken";
import { Agent } from "./support-admin.service";

type AdminRequest = Request & { supportAgent?: Agent };

/* Platform staff sign in through the admin project, with a secret no ERP token is signed with. */
@Injectable()
export class SupportAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AdminRequest>();
    const secret = process.env.SUPPORT_ADMIN_JWT_KEY || "";
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!secret || secret === process.env.JWT_KEY || !token) throw new UnauthorizedException("Not authorised.");
    try {
      const claims = jwt.verify(token, secret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
      const agentUID = Number(claims.agentUID);
      if (claims.scope !== "support-admin" || !claims.exp || !Number.isInteger(agentUID) || agentUID <= 0) throw new Error("claims");
      req.supportAgent = { agentUID, agentName: String(claims.agentName || "Support") };
      return true;
    } catch {
      throw new UnauthorizedException("Not authorised.");
    }
  }
}

export const SupportAgent = createParamDecorator((_data: unknown, ctx: ExecutionContext): Agent => {
  return ctx.switchToHttp().getRequest<AdminRequest>().supportAgent as Agent;
});
