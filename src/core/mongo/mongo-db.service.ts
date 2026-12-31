import { Injectable } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { ClientSession, Connection } from "mongoose";
import type { Collection, Document as BsonDocument } from "mongodb";
import { MongoDbName } from "./mongo-databases";

interface CounterDoc {
  _id: string;
  seq: number;
}

/**
 * Multi-database MongoDB Atlas helper over a single shared Mongoose connection.
 * Preserves exact 1:1 MySQL database names (`Global`, `Modules`, `Organisation`, ...)
 * and table/collection names (`TaxDetailsTbl`, `MainMenusTbl`, ...), with per-DB
 * `counters` collections for numeric UIDs used across table references.
 */
@Injectable()
export class MongoDbService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** Returns a cached Mongoose DB handle for the given exact database name. */
  db(dbName: MongoDbName): Connection {
    return this.connection.useDb(dbName, { useCache: true });
  }

  /** Returns a typed native collection handle inside the given database. */
  collection<T extends BsonDocument = BsonDocument>(dbName: MongoDbName, collectionName: string): Collection<T> {
    return this.db(dbName).db!.collection<T>(collectionName);
  }

  /**
   * Atomically increments and returns the next numeric ID for a table inside `<dbName>.counters`.
   * Example: `nextId(MONGO_DB.Organisation, "OrgUID")`
   */
  async nextId(dbName: MongoDbName, counterName: string, session?: ClientSession): Promise<number> {
    const counters = this.db(dbName).db!.collection<CounterDoc>("counters");
    const doc = await counters.findOneAndUpdate(
      { _id: counterName },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: "after", session }
    );
    return doc?.seq ?? 1;
  }

  /** Reserves a contiguous batch of numeric IDs from `<dbName>.counters`. */
  async nextIdBatch(dbName: MongoDbName, counterName: string, count: number, session?: ClientSession): Promise<number[]> {
    if (count <= 0) return [];
    const counters = this.db(dbName).db!.collection<CounterDoc>("counters");
    const doc = await counters.findOneAndUpdate(
      { _id: counterName },
      { $inc: { seq: count } },
      { upsert: true, returnDocument: "after", session }
    );
    const end = doc?.seq ?? count;
    const start = end - count + 1;
    return Array.from({ length: count }, (_, i) => start + i);
  }

  /** Advances `<dbName>.counters[counterName]` to at least `value` without ever decreasing it. */
  async syncCounter(dbName: MongoDbName, counterName: string, value: number): Promise<number> {
    const counters = this.db(dbName).db!.collection<CounterDoc>("counters");
    const doc = await counters.findOneAndUpdate(
      { _id: counterName },
      { $max: { seq: Math.max(0, Math.trunc(value)) } },
      { upsert: true, returnDocument: "after" }
    );
    return doc?.seq ?? 0;
  }

  /** Reads the current counter value without incrementing it. */
  async currentCounter(dbName: MongoDbName, counterName: string): Promise<number> {
    const doc = await this.db(dbName).db!.collection<CounterDoc>("counters").findOne({ _id: counterName });
    return doc?.seq ?? 0;
  }

  /**
   * Runs a multi-document ACID transaction on the MongoDB Atlas replica set.
   * Works across collections AND across databases on the same cluster.
   */
  async withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }
}
