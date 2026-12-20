import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { AuthModule } from "../../auth/auth.module";
import { SessionSyncModule } from "../session-sync/session-sync.module";
import { AdditionalChargesRepository, AdditionalChargesService } from "./additional-charges.service";
import { BankAccountsRepository } from "./bank-accounts.repository";
import { BankAccountsService } from "./bank-accounts.service";
import { GeneralSettingsService } from "./general-settings.service";
import { PrintConfigRepository } from "./print-config.repository";
import { PrintConfigService } from "./print-config.service";
import {
  AdditionalChargesController,
  BankAccountsController,
  GeneralSettingsController,
  MessageTemplatesController,
  PrefixConfigController,
  ThermalConfigController,
  WorkflowRulesController,
} from "./settings.controller";
import { SettingsLookupsRepository } from "./settings-lookups.repository";
import { WorkflowRulesRepository } from "./workflow-rules.repository";
import { WorkflowRulesService } from "./workflow-rules.service";
import { WorkflowEngineService } from "./workflow-engine.service";
import { WorkflowEngineWorker } from "./workflow-engine.worker";

@Module({
  // AuthModule: the session's settings loaders; SessionSyncModule: writing them back into the session
  imports: [AuthModule, SessionSyncModule, BullModule.registerQueue({ name: "workflow-rules" })],
  controllers: [
    GeneralSettingsController,
    BankAccountsController,
    MessageTemplatesController,
    ThermalConfigController,
    PrefixConfigController,
    AdditionalChargesController,
    WorkflowRulesController,
  ],
  providers: [
    GeneralSettingsService,
    BankAccountsService,
    BankAccountsRepository,
    PrintConfigService,
    PrintConfigRepository,
    AdditionalChargesService,
    AdditionalChargesRepository,
    SettingsLookupsRepository,
    WorkflowRulesRepository,
    WorkflowRulesService,
    WorkflowEngineService,
    WorkflowEngineWorker,
  ],
  exports: [SettingsLookupsRepository, AdditionalChargesRepository, WorkflowEngineService],
})
export class SettingsModule {}
