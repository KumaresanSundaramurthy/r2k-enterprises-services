import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import { WorkflowEngineService } from "./workflow-engine.service";

export interface WorkflowJobData {
  orgUID:       number;
  moduleName:   string;
  triggerEvent: string;
  transData:    Record<string, any>;
}

/* Processes workflow rule jobs from the "workflow-rules" BullMQ queue with 10 concurrent workers. */
@Processor("workflow-rules", { concurrency: 10 })
export class WorkflowEngineWorker extends WorkerHost {
  private readonly logger = new Logger(WorkflowEngineWorker.name);

  constructor(private readonly engine: WorkflowEngineService) {
    super();
  }

  /**
   * @param job - BullMQ job containing WorkflowJobData
   * @returns void
   */
  async process(job: Job<WorkflowJobData>): Promise<void> {
    try {
      await this.engine.processJob(job.data);
    } catch (err) {
      this.logger.error(`Workflow job ${job.id} failed: ${(err as Error).message}`);
      throw err; // rethrow so BullMQ retries
    }
  }
}
