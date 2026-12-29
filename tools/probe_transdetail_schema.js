// One-off schema probe: where does CostCenterUID live?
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
  for (const table of ['TransDetailTbl', 'TransactionsTbl']) {
    const [rows] = await conn.query(
      'SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
      ['Transaction', table],
    );
    console.log('===', table, '(' + rows.length + ' columns) ===');
    console.log(rows.map((r) => `${r.COLUMN_NAME}:${r.DATA_TYPE}${r.IS_NULLABLE === 'YES' ? '?' : ''}`).join(', '));
  }
  const [costCols] = await conn.query(
    'SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME LIKE ? ORDER BY TABLE_NAME',
    ['Transaction', '%CostCenter%'],
  );
  console.log('=== columns like %CostCenter% ===');
  console.log(costCols.map((r) => `${r.TABLE_NAME}.${r.COLUMN_NAME}`).join('\n') || 'none');
  await conn.end();
})().catch((e) => { console.error('PROBE FAIL:', e.message); process.exit(1); });
