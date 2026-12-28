// ERCOT day ahead settlement point prices, from the official ERCOT Public API (report NP4-190-CD).
// The ERCOT website sits behind bot protection and we do not try to get around it. The official API
// needs a free account, so this source only works when the host has these three settings:
//   ERCOT_USERNAME, ERCOT_PASSWORD (the account) and ERCOT_KEY (the subscription key of the Public API).
// Without them it refuses. Hours in the report are Hour Ending in Central prevailing time.
import { needsKey, noData, unreachable } from '../../../lib/errors.mjs';
import { localDateStr, localToUtc } from '../../../lib/time.mjs';

const NAME = 'ERCOT Public API';
const TZ = 'America/Chicago';
const CLIENT = 'fec253ea-0d06-4272-a5e6-b478baeecd70'; // public client id of the ERCOT sign in flow
const TOKEN_URL = 'https://ercotb2c.b2clogin.com/ercotb2c.onmicrosoft.com/B2C_1_PUBAPI-ROPC-FLOW/oauth2/v2.0/token';
const REPORT = 'https://api.ercot.com/api/public-reports/np4-190-cd/dam_stlmnt_pnt_prices';

let token = null, tokenAt = 0;
async function idToken() {
  if (token && Date.now() - tokenAt < 45 * 60000) return token;
  const body = new URLSearchParams({
    username: process.env.ERCOT_USERNAME, password: process.env.ERCOT_PASSWORD, grant_type: 'password',
    scope: `openid ${CLIENT} offline_access`, client_id: CLIENT, response_type: 'id_token',
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw needsKey('ERCOT did not accept the account sign in.');
  const j = await res.json();
  if (!j.id_token) throw needsKey('ERCOT did not accept the account sign in.');
  token = j.id_token; tokenAt = Date.now();
  return token;
}

const days = new Map(); // "point|date" -> { at, rows }
async function dayRows(point, date, ttlMs) {
  const k = `${point}|${date}`;
  const hit = days.get(k);
  if (hit && Date.now() - hit.at < ttlMs) return hit;
  const url = `${REPORT}?deliveryDateFrom=${date}&deliveryDateTo=${date}&settlementPoint=${encodeURIComponent(point)}&size=200`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${await idToken()}`, 'ocp-apim-subscription-key': process.env.ERCOT_KEY }, signal: AbortSignal.timeout(20000) });
  if (res.status === 401 || res.status === 403) { token = null; throw needsKey('ERCOT did not accept the account key.'); }
  if (res.status === 429) throw unreachable('ERCOT is limiting requests right now. Try again in a minute.');
  if (!res.ok) throw unreachable('ERCOT could not be reached.');
  const j = await res.json();
  const names = (j.fields || []).map((f) => f.name);
  const ix = { date: names.indexOf('deliveryDate'), he: names.indexOf('hourEnding'), price: names.indexOf('settlementPointPrice'), dst: names.indexOf('DSTFlag') };
  if (ix.date < 0 || ix.he < 0 || ix.price < 0) throw noData('ERCOT sent back a report without the expected columns.');
  const rows = (j.data || []).map((r) => {
    const [y, mo, d] = String(r[ix.date]).slice(0, 10).split('-').map(Number);
    const he = parseInt(String(r[ix.he]), 10); // "01:00" to "24:00"
    let t = localToUtc(TZ, y, mo, d, he - 1, 0);
    if (t != null && ix.dst >= 0 && (r[ix.dst] === true || r[ix.dst] === 'Y')) t += 3600000; // the repeated hour when clocks go back
    return { t, v: Number(r[ix.price]), he: r[ix.he] };
  }).filter((x) => x.t != null && Number.isFinite(x.v));
  const out = { at: Date.now(), rows, url };
  days.set(k, out);
  if (days.size > 400) days.delete(days.keys().next().value);
  return out;
}

export async function ercot({ zone, startMs, latest, nowMs }) {
  if (!process.env.ERCOT_USERNAME || !process.env.ERCOT_PASSWORD || !process.env.ERCOT_KEY)
    throw needsKey('ERCOT only shares prices through its website, which blocks scripts, and its official public API, which needs a free account and key. Neither is open without that.');
  try {
    const t = latest ? nowMs : startMs;
    const { rows, url } = await dayRows(zone, localDateStr(TZ, t), latest || nowMs - t < 2 * 86400000 ? 600000 : 7 * 86400000);
    if (!rows.length) throw noData('ERCOT has no published day ahead price for that point and day.');
    const x = rows.find((r) => r.t <= t && t < r.t + 3600000);
    if (!x) throw noData('ERCOT has no price in that hour.');
    return { startMs: x.t, endMs: x.t + 3600000, value: x.v, unit: 'USD/MWh', currency: 'USD', market: 'day ahead', grainMin: 60,
      source: { name: NAME, url }, raw: `${url} -> hour ending ${x.he} = ${x.v}` };
  } catch (e) {
    if (e?.kind) throw e;
    throw unreachable('ERCOT could not be reached.');
  }
}
