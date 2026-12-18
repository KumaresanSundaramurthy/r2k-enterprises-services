import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { RemindersService } from "./reminders.service";

/* Fires at 08:00 AM server time every day — no external package needed. */
@Injectable()
export class RemindersCron implements OnApplicationBootstrap {
  private readonly logger = new Logger(RemindersCron.name);

  constructor(private readonly service: RemindersService) {}

  onApplicationBootstrap(): void {
    this.scheduleDaily();
  }

  private scheduleDaily(): void {
    const now     = new Date();
    const next8am = new Date(now);
    next8am.setHours(8, 0, 0, 0);
    if (next8am <= now) next8am.setDate(next8am.getDate() + 1);

    const delay = next8am.getTime() - now.getTime();
    this.logger.log(`Reminders cron scheduled; first run in ${Math.round(delay / 60000)} min`);

    setTimeout(() => {
      void this.run();
      setInterval(() => void this.run(), 24 * 60 * 60 * 1000);
    }, delay);
  }

  private async run(): Promise<void> {
    try {
      await this.service.fireAllReminders();
    } catch (err) {
      this.logger.error("Reminders cron failed", err);
    }
  }
}
