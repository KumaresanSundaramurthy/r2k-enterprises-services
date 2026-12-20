import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { AuthModule } from "../../auth/auth.module";
import { LibrariesModule } from "../../libraries/libraries.module";
import { RemindersController } from "./reminders.controller";
import { RemindersRepository } from "./reminders.repository";
import { RemindersService } from "./reminders.service";
import { RemindersWorker } from "./reminders.worker";

@Module({
  imports: [
    AuthModule,
    LibrariesModule,
    BullModule.registerQueue({ name: "reminders" }),
  ],
  controllers: [RemindersController],
  providers: [RemindersService, RemindersRepository, RemindersWorker],
  exports: [RemindersService],
})
export class RemindersModule {}
