import { Request } from "express";

// The Redis commands a gateway request asks for, whichever of the route shapes it used.
export function requestedCommands(req: Request): unknown[] {
  const { key, field } = req.params as { key?: string; field?: string };
  if (key !== undefined) {
    if (field !== undefined) return [["HGET", key, field]];
    return [[req.path.includes("/hgetall/") ? "HGETALL" : "GET", key]];
  }
  const body: unknown = req.body;
  if (!Array.isArray(body)) return [];
  return req.path.endsWith("/pipeline") ? body : [body];
}
