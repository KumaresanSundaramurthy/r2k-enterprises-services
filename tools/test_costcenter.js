/*
 * Cost-centre round-trip through the transaction engine:
 *   create with costCenterUID -> stored on TransactionsTbl
 *   app edit (carries the value back from InvData) -> preserved
 *   edit that changes it -> updated
 * The test invoice is deleted at the end.
 */
const fs = require('fs');
const mysql = require('mysql2/promise');
require('dotenv').config();

const BASE = 'http://localhost:5000/api/invoices';
const tok = fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/htok.txt', 'utf8').trim();
const H = { 'Content-Type': 'application/json', 'X-R2K-Client': 'app', Authorization: `Bearer ${tok}` };
const ctx = { orgId: 1, userId: 990099, branchId: 1 };

const captured = JSON.parse(fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/v_inv_posts.json', 'utf8'))[0];
const app = JSON.parse(captured.body);

async function post(path, body) {
  const res = await fetch(`${BASE}/${path}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const json = await res.json();
  if (json.Error) throw new Error(`${path} -> ${json.Message}`);
  return json;
}
async function readCostCenter(uid) {
  const conn = await mysql.createConnection({
    host: process.env.READ_DB_HOSTNAME, port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, ssl: { rejectUnauthorized: false },
  });
  const [rows] = await conn.query('SELECT CostCenterUID FROM Transaction.TransactionsTbl WHERE TransUID = ?', [uid]);
  await conn.end();
  return rows.length ? rows[0].CostCenterUID : '<no row>';
}

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.READ_DB_HOSTNAME, port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME, password: process.env.DB_PASSWORD, ssl: { rejectUnauthorized: false },
  });
  const [ccs] = await conn.query('SELECT CostCenterUID, Name, IsDefault FROM Organisation.CostCenterTbl WHERE OrgUID = 1 AND IsDeleted = 0 ORDER BY CostCenterUID LIMIT 5');
  await conn.end();
  console.log('cost centres:', ccs.map((c) => `${c.CostCenterUID}:${c.Name}`).join(', ') || 'NONE');
  if (!ccs.length) { console.log('no cost centres to test with — aborting'); return; }
  const ccA = Number(ccs[0].CostCenterUID);
  const ccB = Number((ccs[1] ?? ccs[0]).CostCenterUID);

  // 1) create WITH a cost centre (the web form posts costCenterUID; the engine must store it on the header)
  const created = await post('addInvoice', { ...app, action: 'save', costCenterUID: ccA, transPrefixSelect: 3, transNumber: await nextNumber() });
  console.log('\n1) created with costCenterUID =', ccA, '->', { TransUID: created.TransUID });
  const fd = await (await fetch(`${BASE}/getFormData?orgId=1&branchId=1&userId=990099&TransUID=${created.TransUID}`, { headers: H })).json();
  console.log('   InvData.CostCenterUID (what the app reads):', fd.InvData.CostCenterUID);
  console.log('   TransactionsTbl.CostCenterUID (DB)        :', await readCostCenter(created.TransUID));
  const okCreate = Number(fd.InvData.CostCenterUID) === ccA && Number(await readCostCenter(created.TransUID)) === ccA;

  // 2) an app-style edit: the form re-posts the value it loaded (this is the preservation path)
  const carried = Number(fd.InvData.CostCenterUID ?? 0) || 0;
  const upd = await post('updateInvoice', {
    ...ctx, TransUID: created.TransUID, ...app,
    transPrefixSelect: Number(fd.InvData.PrefixUID), transNumber: Number(fd.InvData.TransNumber),
    action: 'save', costCenterUID: carried,
  });
  console.log('\n2) app-style edit carried', carried, '->', upd.Message);
  const dbAfterCarry = await readCostCenter(created.TransUID);
  console.log('   DB value now:', dbAfterCarry, Number(dbAfterCarry) === ccA ? '(preserved ✓)' : '(LOST ✗)');

  // 3) change the cost centre
  await post('updateInvoice', {
    ...ctx, TransUID: created.TransUID, ...app,
    transPrefixSelect: Number(fd.InvData.PrefixUID), transNumber: Number(fd.InvData.TransNumber),
    action: 'save', costCenterUID: ccB,
  });
  console.log('\n3) set to', ccB, '-> DB value now:', await readCostCenter(created.TransUID));

  // 4) omit costCenterUID entirely (a client that does not know about the field)
  const noKey = { ...app };
  delete noKey.costCenterUID;
  await post('updateInvoice', {
    ...ctx, TransUID: created.TransUID, ...noKey,
    transPrefixSelect: Number(fd.InvData.PrefixUID), transNumber: Number(fd.InvData.TransNumber), action: 'save',
  });
  console.log('\n4) posted without the key -> DB value now:', await readCostCenter(created.TransUID), '(null = cleared)');

  const del = await post('deleteInvoice', { ...ctx, TransUID: created.TransUID });
  console.log('\ncleanup:', del.Message);
  const preserved = Number(dbAfterCarry) === ccA;
  console.log('\nASSERT create stored the cost centre :', okCreate ? 'PASS' : 'FAIL');
  console.log('ASSERT app edit preserved the cost centre:', preserved ? 'PASS' : 'FAIL');
  if (!okCreate || !preserved) process.exit(1);
})().catch((e) => { console.error('COST-CENTRE TEST FAIL:', e.message); process.exit(1); });

async function nextNumber() {
  const fd = await (await fetch(`${BASE}/getFormData?orgId=1&branchId=1&userId=990099&TransUID=0`, { headers: H })).json();
  return Number(fd.NextNumberMap['3'] ?? 1);
}
