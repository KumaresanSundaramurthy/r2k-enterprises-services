import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

export type VisitorRow = Record<string, unknown>;

const VISIT_TABLE = "WebsiteVisitors.VisitTbl";

@Injectable()
export class WebsiteVisitorsRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  /**
   * @param row - VisitTbl column values
   * @returns Inserted VisitUID
   */
  async insertVisit(row: Record<string, unknown>): Promise<number> {
    const [visitUID] = await this.writer()(VISIT_TABLE).insert(row);
    return Number(visitUID);
  }

  /**
   * @param startUtc - Inclusive UTC start ("YYYY-MM-DD HH:mm:ss")
   * @param endUtc - Exclusive UTC end ("YYYY-MM-DD HH:mm:ss")
   * @returns All visits in the range, oldest first
   */
  listVisitsBetween(startUtc: string, endUtc: string): Promise<VisitorRow[]> {
    return this.read(VISIT_TABLE)
      .select("*")
      .where("CreatedOn", ">=", startUtc)
      .andWhere("CreatedOn", "<", endUtc)
      .orderBy("CreatedOn", "asc")
      .orderBy("VisitUID", "asc") as Promise<VisitorRow[]>;
  }
}
