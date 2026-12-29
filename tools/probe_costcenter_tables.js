// One-off probe: cost-centre columns on the sibling write paths (expenses / indirect income / payments).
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
  for (const table of ['ExpensesTbl', 'IndirectIncomeTbl', 'PaymentsTbl', 'TransDetailTbl']) {
    const [rows] = await conn.query(
      'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      ['Transaction', table],
    );
    const has = rows.some((r) => r.COLUMN_NAME === 'CostCenterUID');
    console.log(`Transaction.${table}: ${rows.length} columns, CostCenterUID=${has ? 'YES' : 'NO'}`);
  }
  await conn.end();
})().catch((e) => { console.error('PROBE FAIL:', e.message); process.exit(1); });
