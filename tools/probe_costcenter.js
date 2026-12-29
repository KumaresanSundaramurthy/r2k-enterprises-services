// One-off probe: does the CostCenter feature exist anywhere in this MySQL instance?
require('dotenv').config();
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.READ_DB_HOSTNAME,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    ssl: { rejectUnauthorized: false },
  });
  const [dbs] = await conn.query('SHOW DATABASES');
  console.log('databases:', dbs.map((d) => Object.values(d)[0]).join(', '));

  const [cols] = await conn.query(
    'SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE COLUMN_NAME LIKE ? ORDER BY TABLE_SCHEMA, TABLE_NAME',
    ['%CostCenter%'],
  );
  console.log('=== columns like %CostCenter% (all schemas) ===');
  console.log(cols.length ? cols.map((r) => `${r.TABLE_SCHEMA}.${r.TABLE_NAME}.${r.COLUMN_NAME}`).join('\n') : 'NONE');

  const [tbls] = await conn.query(
    'SELECT TABLE_SCHEMA, TABLE_NAME FROM information_schema.TABLES WHERE TABLE_NAME LIKE ? ORDER BY TABLE_SCHEMA',
    ['%ost%enter%'],
  );
  console.log('=== tables like cost%center% ===');
  console.log(tbls.length ? tbls.map((r) => `${r.TABLE_SCHEMA}.${r.TABLE_NAME}`).join('\n') : 'NONE');
  await conn.end();
})().catch((e) => { console.error('PROBE FAIL:', e.message); process.exit(1); });
