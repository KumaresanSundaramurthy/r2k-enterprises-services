import { BadGatewayException, BadRequestException, Injectable, Logger } from "@nestjs/common";

// Upstash REST store shared with CI3 (CI3's Upstashservice): browser-readable flags and caches such as credit-settings.
@Injectable()
export class UpstashService {
  private readonly logger = new Logger(UpstashService.name);

  /* "" for production, "S" for dev/staging — mirrors CI3's envFlag().
     CI_ENV is authoritative so a platform VERCEL_ENV value cannot override
     the app's configured environment. VERCEL_ENV is only a fallback. */
  private envFlag(): string {
    const env = (process.env.CI_ENV || process.env.VERCEL_ENV || "production")
      .trim()
      .toLowerCase();
    return env === "production" ? "" : "S";
  }

  envKey(key: string): string {
    const f = this.envFlag();
    return f ? `${f}-${key}` : key;
  }

  orgKey(type: string, orgToken: string): string {
    if (!orgToken) return type;
    const f = this.envFlag();
    return f ? `${orgToken.toLowerCase()}-${f}-${type}` : `${orgToken.toLowerCase()}-${type}`;
  }

  globalKey(type: string): string {
    return `r2k-${type}`;
  }

  userKey(type: string, userUID: number | string, orgToken: string, channel: "WEB" | "APP" = "WEB"): string {
    // Mobile caches live in their own namespace so a days-long app session never rewrites the
    // web caches (which keep the 12h LOGIN_EXPIRE_SECS contract), and vice-versa.
    const base = channel === "APP" ? `app-${type}` : type;
    if (!orgToken) return `${base}-${userUID}`;
    const f = this.envFlag();
    return f ? `${orgToken.toLowerCase()}-${f}-${base}-${userUID}` : `${orgToken.toLowerCase()}-${base}-${userUID}`;
  }

  // Single-session slot per client channel. WEB keeps the historical key (CI3's Middleware reads
  // the same one); the mobile app has its own slot, so app and browser coexist and each still
  // enforces one-session-per-device-class.
  activeSessionKey(userUID: number | string, channel: "WEB" | "APP"): string {
    return this.envKey(channel === "APP" ? `UserActiveSession_${userUID}-APP` : `UserActiveSession_${userUID}`);
  }

  // JSON values come back decoded (CI3 json_decode($raw, true)); anything else is returned as stored.
  async get<T = unknown>(key: string): Promise<T | null> {
    const raw = await this.command<string | null>(["GET", key], true);
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const command = ["SET", key, typeof value === "string" ? value : JSON.stringify(value)];
    if (ttlSeconds > 0) command.push("EX", String(ttlSeconds));
    await this.command(command);
  }

  /** SET key value NX EX seconds — distinguishes acquired, already-locked, and Redis failures. */
  async setIfAbsent(key: string, value: unknown, ttlSeconds: number): Promise<"OK" | "EXISTS" | "ERROR"> {
    const url = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || "";
    if (!url || !token) return "ERROR";
    const command = ["SET", key, typeof value === "string" ? value : JSON.stringify(value), "NX"];
    if (ttlSeconds > 0) command.push("EX", String(ttlSeconds));
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { result?: unknown; error?: string };
      if (body.error) throw new Error(body.error);
      return body.result === "OK" ? "OK" : "EXISTS";
    } catch (err) {
      this.logger.warn(`Upstash SET NX ${key} failed: ${(err as Error).message}`);
      return "ERROR";
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length > 0) await this.command(["DEL", ...keys]);
  }

  // HSET key field value [field value ...] — CI3 hmset(); values are stored as given
  async hset(key: string, fields: Record<string, string>): Promise<void> {
    const pairs = Object.entries(fields).flat();
    if (pairs.length > 0) await this.command(["HSET", key, ...pairs]);
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    if (fields.length > 0) await this.command(["HDEL", key, ...fields]);
  }

  async sadd(key: string, ...members: string[]): Promise<void> {
    if (members.length > 0) await this.command(["SADD", key, ...members]);
  }

  async srem(key: string, ...members: string[]): Promise<void> {
    if (members.length > 0) await this.command(["SREM", key, ...members]);
  }

  async smembers(key: string): Promise<string[]> {
    return (await this.command<string[]>(["SMEMBERS", key])) ?? [];
  }

  // Counter that expires ttlSeconds after its first hit; null when Redis is unavailable
  async incr(key: string, ttlSeconds: number): Promise<number | null> {
    const count = await this.command<number>(["INCR", key]);
    if (count === 1) await this.expire(key, ttlSeconds);
    return count;
  }

  async expire(key: string, ttlSeconds: number): Promise<void> {
    await this.command(["EXPIRE", key, String(Math.floor(ttlSeconds))]);
  }

  async ttl(key: string): Promise<number> {
    return (await this.command<number>(["TTL", key])) ?? -2;
  }

  // Several commands in one request (Upstash /pipeline), like CI3 pipeline()
  async pipeline(commands: string[][]): Promise<void> {
    const url = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || "";
    if (!url || !token || commands.length === 0) return;
    try {
      const res = await fetch(`${url}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(commands),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      this.logger.warn(`Upstash pipeline (${commands.map((c) => c[0]).join(",")}) failed: ${(err as Error).message}`);
    }
  }

  /* Forwards a command (or a pipeline) and returns Upstash's own reply body, for the browser cache gateway.
     Callers must have authorised every key first. */
  async proxy(path: "" | "/pipeline", payload: string[] | string[][]): Promise<unknown> {
    const url = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || "";
    if (!url || !token) throw new BadGatewayException("Cache is not configured.");

    let res: Response;
    try {
      res = await fetch(url + path, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      this.logger.warn(`Upstash proxy failed: ${(err as Error).message}`);
      throw new BadGatewayException("Cache is unavailable.");
    }
    // 400 is a command error (e.g. wrong key type); callers treat it as a miss
    if (res.status === 400) throw new BadRequestException("Cache command failed.");
    if (!res.ok) {
      this.logger.warn(`Upstash proxy failed: HTTP ${res.status}`);
      throw new BadGatewayException("Cache is unavailable.");
    }
    return res.json();
  }

  // Cache failures never break a request: they are logged and treated as a miss.
  // readonly=true → UPSTASH_REDIS_REST_READONLY_TOKEN (falls back to read-write if unset)
  private async command<T>(command: string[], readonly = false): Promise<T | null> {
    const url = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
    const rwToken = process.env.UPSTASH_REDIS_REST_TOKEN || "";
    const token = readonly ? (process.env.UPSTASH_REDIS_REST_READONLY_TOKEN || rwToken) : rwToken;
    if (!url || !token) return null;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { result?: T; error?: string };
      if (body.error) throw new Error(body.error);
      return body.result ?? null;
    } catch (err) {
      this.logger.warn(`Upstash ${command[0]} ${command[1]} failed: ${(err as Error).message}`);
      return null;
    }
  }
}
