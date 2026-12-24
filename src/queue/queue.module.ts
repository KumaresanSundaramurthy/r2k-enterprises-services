import { BullModule } from "@nestjs/bullmq";
import { Global, Module } from "@nestjs/common";

@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host:     process.env.REDIS_HOST     || "localhost",
        port:     Number(process.env.REDIS_PORT     || 6379),
        db:       Number(process.env.REDIS_DATABASE || 0),
        username: process.env.REDIS_USERNAME || undefined,
        password: process.env.REDIS_PASSWORD || undefined,
        tls: process.env.REDIS_PROTOCOL === "tls" || process.env.REDIS_PROTOCOL === "rediss" ? {} : undefined,
      },
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
