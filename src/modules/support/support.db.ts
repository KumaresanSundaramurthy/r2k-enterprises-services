import Knex, { Knex as KnexType } from "knex";

/* Own pools for the Support database: every connection works in UTC and dates come back as plain strings. */
function createPool(host: string | undefined): KnexType {
  return Knex({
    client: "mysql2",
    connection: {
      host,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      ssl: { rejectUnauthorized: false },
      timezone: "Z",
      dateStrings: true,
    },
    pool: {
      min: 0,
      max: Number(process.env.DB_POOL_MAX || 10),
      afterCreate: (conn: { query: (sql: string, cb: (err: Error | null) => void) => void }, done: (err: Error | null, conn: unknown) => void) => {
        conn.query("SET time_zone = '+00:00'", (err) => done(err, conn));
      },
    },
  });
}

export const supportRead = createPool(process.env.READ_DB_HOSTNAME);
export const supportWrite = createPool(process.env.WRITE_DB_HOSTNAME);
