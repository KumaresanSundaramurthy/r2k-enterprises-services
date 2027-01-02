import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { CacheGatewayController } from "./cache-gateway.controller";
import { CacheGatewayGuard } from "./cache-gateway.guard";

@Module({
  // AuthModule provides the session guard
  imports: [AuthModule],
  controllers: [CacheGatewayController],
  providers: [CacheGatewayGuard],
})
export class CacheGatewayModule {}
