/* Which "draft" spellings does addInvoice honour? */
const fs = require('fs');
const BASE = 'http://localhost:5000/api/invoices';
const tok = fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/htok.txt', 'utf8').trim();
const H = { 'Content-Type': 'application/json', 'X-R2K-Client': 'app', Authorization: `Bearer ${tok}` };

const item = [{
  id: 1, itemName: 'Bearing - 5206 2RS', quantity: 1, unitPrice: 100, taxPercent: 0,
  cgstPercent: 0, sgstPercent: 0, igstPercent: 0, taxDetailsUID: 7, discount: 0, discountType: 'Percentage',
  discountTypeUID: 1, discountAmount: 0, discount_amount: 0, line_total: 100, taxableAmount: 100,
  sellingPrice: 100, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, taxAmount: 0, net_total: 100,
  primaryUnit: 'PCS', description: '', partNumber: '', categoryUID: 2, categoryName: 'Bearings',
  purchasePrice: 175, purchasePriceIsIncl: true, mrp: 340, hsnCode: '',
}];

const base = {
  orgId: 1, userId: 990099, branchId: 1, customerSearch: 60, transDate: '2026-12-29', dueDate: '2027-01-05',
  invoiceType: 'Regular', isInterState: 0, placeOfSupplyCode: '33', placeOfSupplyName: 'Tamil Nadu',
  SubTotal: 100, DiscountAmount: 0, TaxAmount: 0, CgstAmount: 0, SgstAmount: 0, IgstAmount: 0,
  RoundOff: 0, NetAmount: 100, Items: JSON.stringify(item), action: 'draft',
  PaymentRows: '[]', RecordPayment: 0, IsFullyPaid: 0, CreditNoteUID: 0, SignatureUID: 0,
};

async function tryDraft(label, patch) {
  const body = { ...base, ...patch };
  const res = await fetch(`${BASE}/addInvoice`, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const json = await res.json();
  if (json.Error) { console.log(`${label}: ERROR ${json.Message}`); return null; }
  const fd = await (await fetch(`${BASE}/getFormData?orgId=1&branchId=1&userId=990099&TransUID=${json.TransUID}`, { headers: H })).json();
  const out = { TransUID: json.TransUID, DocStatus: fd.InvData?.DocStatus, UniqueNumber: fd.InvData?.UniqueNumber ?? null };
  console.log(`${label}:`, out);
  return out;
}

(async () => {
  const created = [];
  for (const [label, patch] of [
    ['action:"draft"', {}],
    ['Action:"draft"', { Action: 'draft' }],
    ['no action key', (() => { const c = { ...base }; return c; })()],
  ]) {
    const r = await tryDraft(label, patch);
    if (r) created.push(r.TransUID);
  }
  console.log('created:', created.join(', '));
  fs.writeFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/roundtrip_created.json', JSON.stringify(created));
})();
