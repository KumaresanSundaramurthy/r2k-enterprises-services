import { Allow, IsNotEmpty, IsString } from "class-validator";

/** Public page-view payload sent by js/core/visitor_tracker.js on the CI3 website. */
export class TrackVisitDto {
  @IsString()
  @IsNotEmpty()
  pageUrl!: string;

  @Allow() visitorId?: string;
  @Allow() sessionId?: string;
  @Allow() isNewVisitor?: boolean | number;
  @Allow() pagePath?: string;
  @Allow() pageTitle?: string;
  @Allow() referrer?: string;
  @Allow() utmSource?: string;
  @Allow() utmMedium?: string;
  @Allow() utmCampaign?: string;
  @Allow() utmTerm?: string;
  @Allow() utmContent?: string;
  @Allow() gclid?: string;
  @Allow() fbclid?: string;
  @Allow() language?: string;
  @Allow() languages?: string;
  @Allow() timezone?: string;
  @Allow() timezoneOffset?: number;
  @Allow() screenWidth?: number;
  @Allow() screenHeight?: number;
  @Allow() viewportWidth?: number;
  @Allow() viewportHeight?: number;
  @Allow() pixelRatio?: number;
  @Allow() colorScheme?: string;
  @Allow() platform?: string;
  @Allow() hardwareConcurrency?: number;
  @Allow() deviceMemory?: number;
  @Allow() connectionType?: string;
  @Allow() touchSupport?: boolean | number;
  @Allow() clientTimestamp?: string;
  @Allow() extra?: Record<string, unknown>;
}
