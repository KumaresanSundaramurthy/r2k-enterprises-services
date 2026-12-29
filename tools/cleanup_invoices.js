/* Removes the invoice UIDs listed in roundtrip_created.json (probe leftovers). */
const fs = require('fs');
const BASE = 'http://localhost:5000/api/invoices';
const tok = fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/htok.txt', 'utf8').trim();
const H = { 'Content-Type': 'application/json', 'X-R2K-Client': 'app', Authorization: `Bearer ${tok}` };
const ids = JSON.parse(fs.readFileSync('C:/Users/Kumar/AppData/Local/Temp/opencode/roundtrip_created.json', 'utf8'));

(async () => {
  for (const uid of ids) {
    const res = await fetch(`${BASE}/deleteInvoice`, {
      method: 'POST', headers: H, body: JSON.stringify({ orgId: 1, userId: 990099, branchId: 1, TransUID: uid }),
    });
    const json = await res.json();
    console.log(uid, '->', json.Error ? `ERROR ${json.Message}` : json.Message);
  }
  // confirm the org is back to its pre-test counts
  const f = encodeURIComponent(JSON.stringify({ DateFrom: '2026-04-01', DateTo: '2027-03-31' }));
  const page = await (await fetch(`http://localhost:5000/api/transactions/getPageDetails/103/1?orgId=1&branchId=1&RowLimit=1&ShowStats=1&Filter=${f}`, { headers: H })).json();
  console.log('current FY ->', 'total(non-draft):', page.TotalCount, 'stats:', JSON.stringify(page.SummaryStats));
})();
