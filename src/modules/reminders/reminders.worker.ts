import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import { RemindersService } from "./reminders.service";

export interface ReminderJobData {
  orgUID:        number;
  ruleUID:       number;
  transUID:      number;
  customerUID:   number;
  customerEmail: string;
  customerName:  string;
  subject:       string;
  html:          string;
  replyTo:       string | null;
  cc:            string | null;
  bcc:           string | null;
}

/* Processes reminder jobs from the "reminders" BullMQ queue with 20 concurrent workers. */
@Processor("reminders", { concurrency: 20 })
export class RemindersWorker extends WorkerHost {
  private readonly logger = new Logger(RemindersWorker.name);

  constructor(private readonly service: RemindersService) {
    super();
  }

  /**
   * @param job - BullMQ job containing ReminderJobData
   * @returns void
   */
  async process(job: Job<ReminderJobData>): Promise<void> {
    try {
      await this.service.processSingleReminder(job.data);
    } catch (err) {
      this.logger.error(`Job ${job.id} failed: ${(err as Error).message}`);
      throw err; // rethrow so BullMQ retries
    }
  }
}
