import { Global, Logger, Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { MongoDbService } from "./mongo-db.service";

const logger = new Logger("MongoModule");

/**
 * Global MongoDB Atlas connection via Mongoose (one pooled connection, multi-DB via `useDb()`).
 * Mirrors the exact MySQL database names (`Global`, `Modules`, `Organisation`, ...) and table names.
 * Low default pool size (`minPoolSize: 0`, `maxPoolSize: 5`) keeps Vercel serverless within Atlas limits.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forRootAsync({
      useFactory: () => {
        const uri = (process.env.MONGODB_URI || "").trim();
        if (!uri) {
          logger.error("MONGODB_URI is not set in environment.");
          throw new Error("MONGODB_URI environment variable is required.");
        }
        const maxPoolSize = Math.max(1, Number(process.env.MONGO_POOL_MAX || 5));
        return {
          uri,
          maxPoolSize,
          minPoolSize: 0,
          serverSelectionTimeoutMS: 8000,
          socketTimeoutMS: 45000,
          autoIndex: process.env.CI_ENV !== "production",
          connectionFactory: (connection) => {
            connection.on("connected", () => logger.log("MongoDB Atlas connected (multi-DB mirror mode)"));
            connection.on("error", (err: Error) => logger.error(`MongoDB error: ${err.message}`));
            return connection;
          },
        };
      },
    }),
  ],
  providers: [MongoDbService],
  exports: [MongooseModule, MongoDbService],
})
export class MongoModule {}
