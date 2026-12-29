/*
 * Invoice write-path round-trip using the payload the mobile app actually posts
 * (captured by tools/flow_invoices.js into v_inv_posts.json):
 *   draft -> finalise (number + payment) -> verify -> delete
 */
const fs = require('fs');

const BASE = 'http://localhost:5000/api/invoices';
const tok = fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/htok.txt', 'utf8').trim();
const captured = JSON.parse(fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/v_inv_posts.json', 'utf8'))[0];
const app = JSON.parse(captured.body);

const H = { 'Content-Type': 'application/json', 'X-R2K-Client': 'app', Authorization: `Bearer ${tok}` };

async function post(path, body) {
  const res = await fetch(`${BASE}/${path}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const json = await res.json();
  if (json.Error) throw new Error(`${path} -> ${json.Message}`);
  return json;
}
(async () => {
  const ctx = { orgId: app.orgId, userId: app.userId, branchId: app.branchId };

  console.log('=== 1) create DRAFT with the app payload ===');
  const d = await post('addInvoice', app);
  console.log('draft ->', { TransUID: d.TransUID, Message: d.Message });

  console.log('=== 2) read it back in edit mode (what the app would load) ===');
  const fd = await (await fetch(`${BASE}/getFormData?orgId=1&branchId=1&userId=990099&TransUID=${d.TransUID}`, { headers: H })).json();
  console.log('form ->', {
    IsEditMode: fd.IsEditMode, DocStatus: fd.InvData.DocStatus,
    UniqueNumber: fd.InvData.UniqueNumber, PrefixUID: fd.InvData.PrefixUID,
    items: (fd.InvItems ?? []).length, NextNumber: fd.NextNumberMap,
  });

  console.log('=== 3) finalise the draft: app payload + number + ₹300 UPI payment ===');
  const next = fd.NextNumberMap[String(fd.InvData.PrefixUID)] ?? fd.NextNumberMap['3'];
  const finalise = {
    ...app,
    TransUID: d.TransUID,
    transPrefixSelect: Number(fd.InvData.PrefixUID),
    transNumber: Number(next),
    action: 'save',
    RecordPayment: 1,
    IsFullyPaid: 0,
    PaymentRows: JSON.stringify([{ paymentTypeUID: 4, amount: 300, bankAccountUID: null, paymentDate: app.transDate, referenceNo: '', notes: '' }]),
  };
  const u = await post('updateInvoice', finalise);
  console.log('update ->', { TransUID: u.TransUID, Message: u.Message });

  console.log('=== 4) verify the finalised document ===');
  const v = await (await fetch(`${BASE}/getFormData?orgId=1&branchId=1&userId=990099&TransUID=${u.TransUID}`, { headers: H })).json();
  console.log('document ->', {
    UniqueNumber: v.InvData.UniqueNumber, DocStatus: v.InvData.DocStatus,
    NetAmount: v.InvData.NetAmount, PaidAmount: v.InvData.PaidAmount,
    BalanceAmount: v.InvData.BalanceAmount, IsFullyPaid: v.InvData.IsFullyPaid,
    Tax: `${v.InvData.CgstAmount} + ${v.InvData.SgstAmount}`,
  });
  console.log('items ->', (v.InvItems ?? []).map((i) => `${i.ProductName} x${i.Quantity} taxable=${i.TaxableAmount} tax=${i.TaxAmount} net=${i.NetAmount}`));

  console.log('=== 5) cleanup ===');
  const c = await post('deleteInvoice', { ...ctx, TransUID: u.TransUID });
  console.log('delete ->', c.Message);

  // the draft's TransUID can change when it is numbered; make sure nothing is left behind
  if (String(c.TransUID ?? u.TransUID) !== String(d.TransUID)) {
    try { await post('deleteInvoice', { ...ctx, TransUID: d.TransUID }); console.log('also removed original draft'); } catch { /* already gone */ }
  }
  console.log('\nROUND-TRIP OK');
})().catch((e) => { console.error('ROUND-TRIP FAIL:', e.message); process.exit(1); });
