// Great Britain day ahead (N2EX through the Nord Pool data portal) and the old date behaviour of the portal.
// Uses its own empty cache folder so every answer is fetched fresh. Portal calls are spaced at least a second apart.
// Run: node test/grid-replay.mjs
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.BACKCAST_CACHE = mkdtempSync(join(tmpdir(), 'grid-replay-'));
const realFetch = globalThis.fetch;
let block401 = false, lastPortal = 0;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('dataportal-api.nordpoolgroup.com')) {
    const wait = lastPortal + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastPortal = Date.now();
    if (block401) return new Response('', { status: 401 });
  }
  return realFetch(url, opts);
};
const { gridPrice } = await import('../src/engines/grid/service.mjs');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
};
const raw = async (url) => (await realFetch(url, { headers: { 'user-agent': 'backcast/0.1 (public data client)' } })).json();
const cetDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(new Date(ms));
const DAY = 86400000, HOUR = 3600000;
const now = Date.now();
const at = (daysAgo, h, m) => { const d = new Date(now - daysAgo * DAY); d.setUTCHours(h, m, 0, 0); return d.toISOString().replace('.000Z', 'Z'); };
const ask = (zone, t) => gridPrice({ node_or_zone: zone, interval_start: t });
const usd = (v) => (Math.round(v * 100) / 100).toFixed(2);

// 1. Inside the window: the N2EX day ahead hour, checked against the raw portal row.
for (const [label, t] of [['HH:00', at(5, 17, 0)], ['HH:30', at(9, 9, 30)]]) {
  const r = await ask('GB', t), b = r.body, t0 = Date.parse(t);
  console.log(`\nGB inside window ${label} ${t}\n  ${r.status === 200 ? b.answer : b.error}`);
  if (r.status !== 200) { check(`GB ${t} answers`, false, b.error); continue; }
  const url = `https://dataportal-api.nordpoolgroup.com/api/DayAheadPrices?date=${cetDate(t0)}&market=N2EX_DayAhead&deliveryArea=UK&currency=GBP`;
  await new Promise((r) => setTimeout(r, 1200));
  const j = await raw(url);
  const row = j.multiAreaEntries.find((e) => Date.parse(e.deliveryStart) <= t0 && t0 < Date.parse(e.deliveryEnd));
  console.log(`  raw ${url}\n  raw row ${JSON.stringify(row)}\n  ours ${b.native_price} GBP/MWh, ${b.interval_start} to ${b.interval_end}`);
  check(`GB ${t} price equals the raw N2EX row`, row && b.native_price === row.entryPerArea.UK);
  check(`GB ${t} interval is the real hour of that price`, row && b.interval_start === row.deliveryStart && b.interval_end === row.deliveryEnd && Date.parse(b.interval_end) - Date.parse(b.interval_start) === HOUR);
  check(`GB ${t} leads with dollars then pounds, from the portal`, b.answer.includes(`day ahead price for`) && b.answer.includes(`was ${usd(b.lmp_usd_per_mwh)} USD/MWh (${b.native_price} GBP/MWh), from Nord Pool data portal.`), b.answer);
  check(`GB ${t} answer sentence carries no market index figure`, !b.answer.includes(String(b.market_index_gbp_per_mwh)));
  check(`GB ${t} keeps the Elexon Market Index price for the half hour in a field`, typeof b.market_index_gbp_per_mwh === 'number' && Date.parse(b.market_index_end) - Date.parse(b.market_index_start) === 1800000 && Date.parse(b.market_index_start) <= t0 && t0 < Date.parse(b.market_index_end), `${b.market_index_gbp_per_mwh} ${b.market_index_start}`);
  // The market index field against the raw Elexon row.
  const eurl = b.market_index_source_url;
  const ej = await raw(eurl);
  const er = ej.data.find((x) => x.dataProvider === 'APXMIDP' && x.volume > 0 && Date.parse(x.startTime) === Date.parse(b.market_index_start));
  console.log(`  raw ${eurl}\n  raw row ${JSON.stringify(er)}\n  ours market index ${b.market_index_gbp_per_mwh}`);
  check(`GB ${t} market index field equals the raw Elexon row`, er && er.price === b.market_index_gbp_per_mwh);
  check(`GB ${t} operator is the N2EX auction`, b.operator === 'N2EX day ahead auction');
}

// 2. Outside the window: Elexon Market Index as before, with a true note.
{
  const t = '2025-02-06T01:00:00Z', r = await ask('GB', t), b = r.body;
  console.log(`\nGB outside window ${t}\n  ${r.status === 200 ? b.answer : b.error}`);
  check('GB 2025-02-06 answers from Elexon', r.status === 200 && b.source_name === 'Elexon BMRS (Great Britain)' && b.market.startsWith('market index') && b.operator === 'Elexon', b.source_name);
  check('GB 2025-02-06 note is true', r.status === 200 && b.limitations.some((x) => x.includes('public only for recent dates') && x.includes('Elexon Market Index')));
  check('GB 2025-02-06 half hour interval', r.status === 200 && Date.parse(b.interval_end) - Date.parse(b.interval_start) === 1800000);
}

// 3. Portal answers 401 for a date inside the window: fall back to Elexon, no error.
{
  block401 = true;
  const t = at(3, 12, 0), r = await ask('GB', t), b = r.body;
  block401 = false;
  console.log(`\nGB portal answers 401 ${t}\n  ${r.status === 200 ? b.answer : b.error}`);
  check('GB with the portal refusing falls back to Elexon', r.status === 200 && b.source_name === 'Elexon BMRS (Great Britain)' && b.native_currency === 'GBP', b.source_name || b.error);
}

// 4. Nordic zone older than the window: answered from the history source of that zone, named in the answer.
for (const [z, src] of [['NO1', /hvakosterstrommen\.no, a relay of the ENTSO-E day ahead record/], ['FI', /Elering/]]) {
  const r = await ask(z, '2025-02-06T17:00:00Z');
  console.log(`\n${z} 2025-02-06T17:00:00Z\n  ${r.status} ${r.status === 200 ? r.body.answer : `${r.body.error} (${r.body.reason}) internal: ${r.internal}`}`);
  check(`${z} old date is answered and names its history source`, r.status === 200 && src.test(r.body.source_name) && r.body.native_currency === 'EUR' && Date.parse(r.body.interval_end) - Date.parse(r.body.interval_start) === 3600000, r.body.source_name || r.body.error);
}
{
  // North, Central, West and South East Norway after the move to 15 minute prices and before the portal's window:
  // no keyless source holds the quarter hour prices. A time on the hour is answered with the hourly average the
  // relay publishes, and says so. A quarter hour is one plain sentence, never a 5xx.
  const r = await ask('NO1', '2025-11-15T17:00:00Z'), b = r.body;
  console.log(`\nNO1 2025-11-15T17:00:00Z\n  ${r.status} ${r.status === 200 ? b.answer : `${b.error} (${b.reason})`}`);
  check('NO1 on the hour in that stretch is the hourly average and says so', r.status === 200 && /\(hourly average\)/.test(b.source_name) && /hourly average/.test(b.answer) && Date.parse(b.interval_end) - Date.parse(b.interval_start) === 3600000 && b.limitations.some((x) => x.includes('average price of the whole hour')), b.source_name || b.error);
  const q = await ask('NO1', '2025-11-15T17:15:00Z');
  console.log(`\nNO1 2025-11-15T17:15:00Z\n  ${q.status} ${q.body.error} (${q.body.reason}) internal: ${q.internal}`);
  check('NO1 quarter hour in that stretch is a plain refusal below 500', q.status === 404 && /^[A-Z][^.]*\.$/.test(q.body.error) && !/\d/.test(q.body.error));
}
{
  // The hourly average of the relay against the four published quarter hours, on a day the portal still serves.
  const { relayNo } = await import('../src/engines/grid/sources/relay.mjs');
  const { nordpool } = await import('../src/engines/grid/sources/nordpool.mjs');
  let worst = 0, n = 0;
  for (const z of ['NO1', 'NO3', 'NO4', 'NO5']) for (const h of [3, 8, 12, 17, 20]) {
    const t = Date.parse(at(5, h, 0));
    const qs = [];
    for (let k = 0; k < 4; k++) qs.push((await nordpool({ zone: z, startMs: t + k * 900000, latest: false, nowMs: Date.now() })).value);
    const avg = qs.reduce((x, y) => x + y, 0) / 4;
    const rel = await relayNo({ zone: z, startMs: t, latest: false, nowMs: Date.now() });
    worst = Math.max(worst, Math.abs(rel.value - avg)); n++;
  }
  console.log(`\nRelay hourly average against the four published quarter hours: ${n} hours, largest gap ${worst.toFixed(4)} EUR/MWh`);
  check('relay hourly average is within a cent of the average of the four quarter hours', n === 20 && worst <= 0.0101, worst.toFixed(4));
}
{
  // A Nordic zone that another source carries is routed to it.
  const r = await ask('NO2', '2025-02-06T17:00:00Z');
  console.log(`\nNO2 2025-02-06T17:00:00Z\n  ${r.status} ${r.status === 200 ? r.body.answer : r.body.error}`);
  check('NO2 old date is answered by SMARD', r.status === 200 && /SMARD/.test(r.body.source_name), r.body.source_name);
}

console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
