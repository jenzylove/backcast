// A country named alone ("China", "Kenya") means the country, never a small town of the same name elsewhere.
// Fixed rule: the country is answered at its capital city, at the capital's coordinates, both as the World Bank
// country list gives them (https://api.worldbank.org/v2/country?format=json&per_page=400, fields capitalCity,
// latitude and longitude, which are the capital's). The answer says so in its first sentence and in limitations.
// Names are matched with the shared country finder in src/engines/cap/markets.mjs (read only).
import { getText, DAY } from '../../lib/http.mjs';
import { warmMarkets, findPlace, place } from '../cap/markets.mjs';
import { deadline } from './nws.mjs';

const LIST_URL = 'https://api.worldbank.org/v2/country?format=json&per_page=400';
export const COUNTRY_SOURCE = { name: 'World Bank country list (capital city and its coordinates)', url: LIST_URL };

let capitals = null, pending = null;
async function load() {
  const { text } = await getText(LIST_URL, { ttlMs: 7 * DAY, timeoutMs: 15000 });
  const rows = JSON.parse(text)[1] || [];
  const m = new Map();
  for (const r of rows) {
    const lat = Number(r.latitude), lon = Number(r.longitude);
    if (!r.capitalCity || !Number.isFinite(lat) || !Number.isFinite(lon) || r.latitude === '') continue;
    m.set(r.id, { capital: r.capitalCity.trim(), lat, lon, iso2: r.iso2Code });
  }
  if (m.size < 150) throw new Error('short list');
  capitals = m;
  return m;
}
export function warmCountries() {
  if (capitals) return Promise.resolve(capitals);
  if (!pending) pending = Promise.all([load(), warmMarkets()]).then(([m]) => m).finally(() => { pending = null; });
  return pending;
}

// text: the cleaned place text. Returns { id, name, iso2, capital, lat, lon } when the whole text is one country,
// else null. Waits at most waitMs for the lists on a cold start.
export async function countryOf(text, waitMs = 1200) {
  if (/[;]/.test(text) || text.length > 60) return null;
  try { await deadline(warmCountries(), waitMs, 'The country list'); } catch { return null; }
  const hit = findPlace(text.replace(/^(?:the\s+)?(?:country\s+of\s+)?/i, ''));
  if (!hit || !hit.whole) return null;
  const p = place(hit.id);
  const c = capitals && capitals.get(hit.id);
  if (!p || p.agg || !c) return null;
  return { id: hit.id, name: p.display.replace(/^the\s+/i, ''), iso2: c.iso2, capital: c.capital, lat: c.lat, lon: c.lon };
}
