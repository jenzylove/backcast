// Writes src/engines/macro/wdi-percent.json: the code and name of every World Development Indicators series whose
// name carries a percent sign. Run by hand when the World Bank adds series: node scripts/build-wdi-list.mjs
import { writeFileSync } from 'node:fs';
const UA = 'backcast/0.1 (public data client)';
const r = await fetch('https://api.worldbank.org/v2/indicator?format=json&per_page=30000&source=2', { headers: { 'user-agent': UA } });
if (!r.ok) throw new Error(`World Bank list answered ${r.status}`);
const j = await r.json();
const rows = j[1].filter((x) => /%/.test(x.name)).map((x) => [x.id, x.name.replace(/\s+/g, ' ').trim()]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
writeFileSync(new URL('../src/engines/macro/wdi-percent.json', import.meta.url), JSON.stringify({ read_on: new Date().toISOString().slice(0, 10), source: 'https://api.worldbank.org/v2/indicator?source=2', rows }) + '\n');
console.log(`${rows.length} percent series of ${j[1].length}`);
