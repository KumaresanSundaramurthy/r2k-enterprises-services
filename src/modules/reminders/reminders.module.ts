import { Module } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module";
import { LibrariesModule } from "../../libraries/libraries.module";
import { RemindersController } from "./reminders.controller";
import { RemindersRepository } from "./reminders.repository";
import { RemindersService } from "./reminders.service";
import { RemindersCron } from "./reminders.cron";

@Module({
  imports: [AuthModule, LibrariesModule],
  controllers: [RemindersController],
  providers: [RemindersService, RemindersRepository, RemindersCron],
  exports: [RemindersService],
})
export class RemindersModule {}
