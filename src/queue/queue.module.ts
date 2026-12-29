import { BullModule } from "@nestjs/bullmq";
import { Global, Module } from "@nestjs/common";

/* Upstash Redis TCP endpoint — same credentials as REST (Upstash uses one token for both) */
const upstashHost = (process.env.UPSTASH_REDIS_REST_URL || "")
  .replace(/^https?:\/\//, "")
  .replace(/\/$/, "");

@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host:     upstashHost,
        port:     6379,
        username: "default",
        password: process.env.UPSTASH_REDIS_REST_TOKEN,
        tls:      {},
      },
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
