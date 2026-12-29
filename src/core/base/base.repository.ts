import { Knex } from "knex";
import { DatabaseService } from "../database/database.service";

/** Helpers every repository shares, so list/search/translation logic is written once. */
export abstract class BaseRepository {
  constructor(protected readonly db: DatabaseService) {}

  protected get read(): Knex {
    return this.db.read;
  }

  /** Write connection, or the open transaction when the write is part of one. */
  protected writer(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db.write;
  }

  /** CI3's group_start() + or_like(col, term, 'both') on several columns. */
  protected whereAnyLike(qb: Knex.QueryBuilder, columns: string[], term: string): void {
    qb.where((group) => {
      for (const column of columns) group.orWhere(column, "like", BaseRepository.likePattern(term));
    });
  }

  /** One column matching any of several values (group_start() + or_like per value). */
  protected whereLikeAnyOf(qb: Knex.QueryBuilder, column: string, values: string[]): void {
    qb.where((group) => {
      for (const value of values) group.orWhere(column, "like", BaseRepository.likePattern(value));
    });
  }

  /** %term% with LIKE wildcards in the term escaped, as CI3's like() does. */
  protected static likePattern(term: string): string {
    return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  }

  /** Whether schema.table exists — for tables CI3 checks in information_schema before using. */
  protected async tableExists(schema: string, table: string): Promise<boolean> {
    const row = await this.read("information_schema.TABLES").select("TABLE_NAME").where({ TABLE_SCHEMA: schema, TABLE_NAME: table }).first();
    return !!row;
  }

  /**
   * Whether a column exists — for columns CI3 reads/writes that no migration creates (e.g.
   * JournalEntries.IsReconciled). Answered once per process and cached.
   */
  protected async columnExists(schema: string, table: string, column: string): Promise<boolean> {
    const key = `${schema}.${table}.${column}`;
    let known = BaseRepository.columns.get(key);
    if (known === undefined) {
      const [head, name, field] = key.split(".");
      const row = await this.read("information_schema.COLUMNS")
        .select("COLUMN_NAME")
        .where({ TABLE_SCHEMA: head, TABLE_NAME: name, COLUMN_NAME: field })
        .first();
      known = !!row;
      BaseRepository.columns.set(key, known);
    }
    return known;
  }

  private static readonly columns = new Map<string, boolean>();

  protected static offset(pageNo: number, limit: number): number {
    return Math.max(0, (pageNo - 1) * limit);
  }
}
