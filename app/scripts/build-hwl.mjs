// Builds app/data/hwl.json: the replay of the HWL Ebsworth hack (28 April 2023) from AusTender contract records.
// Input: data/seed/hwl-replay.json (the real run over the public contract notices) and the official list of
// agencies inside the first run's hwl-match script, ported here. Nothing is typed in by hand except the official list.
// Usage: node scripts/build-hwl.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const seed = JSON.parse(fs.readFileSync(path.join(root, 'data', 'seed', 'hwl-replay.json'), 'utf8'));

// The official list of 62: Home Affairs answer to Senate Estimates question OSE23-127, as at 20 October 2023.
const official = ['Aged Care Quality and Safety Commission', 'AgriFutures Australia', 'Airservices Australia', 'Australian Broadcasting Corporation', 'Australian Commission for Law Enforcement Integrity', 'Australian Communications and Media Authority', 'Australian Competition and Consumer Commission', 'Australian Criminal Intelligence Commission', 'Australian Curriculum, Assessment and Reporting Authority', 'Australian Digital Health Agency', 'Australian Electoral Commission', 'Australian Federal Police', 'Australian Financial Security Authority', 'Australian Institute of Health and Welfare', 'Australian National University', 'Australian Pesticides and Veterinary Medicines Authority', 'Australian Postal Corporation', 'Australian Securities and Investments Commission', 'Australian Taxation Office', 'Civil Aviation Safety Authority', 'Comcare', 'Commonwealth Grants Commission', 'CSIRO', 'Defence Housing Australia', 'Defence Portfolio', 'Department of Agriculture, Fisheries and Forestry', 'Department of Climate Change, Energy, the Environment and Water', 'Department of Education', 'Department of Employment and Workplace Relations', 'Department of Finance', 'Department of Foreign Affairs and Trade', 'Department of Health and Aged Care', 'Department of Home Affairs', 'Department of Industry, Science and Resources', 'Department of Infrastructure', 'Department of Parliamentary Services', 'Department of Social Services', 'Department of the Prime Minister and Cabinet', 'Department of the Treasury', 'Department of Veterans Affairs', 'Digital Transformation Agency', 'Export Finance Australia', 'Fair Work Ombudsman', 'Geoscience Australia', 'Grains Research and Development Corporation', 'Hearing Australia', 'IP Australia', 'National Disability Insurance Agency', 'National Gallery of Australia', 'National Indigenous Australians Agency', 'National Transport Commission', 'NDIS Quality and Safeguards Commission', 'Northern Australia Infrastructure Facility', 'Office of Chemical Safety', 'Office of Parliamentary Counsel', 'Office of the Australian Information Commissioner', 'Organ and Tissue Authority', 'Regional Investment Corporation', 'Reserve Bank of Australia', 'Services Australia', 'Torres Strait Regional Authority', 'WSA Co Limited'];
const key = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/['’.,]/g, '').replace(/\b(the|of|office|australian|australia|department|commonwealth)\b/g, ' ').replace(/\s+/g, ' ').trim();
// Hand written equivalences between the contract record's agency names and the official list (same body, different wording).
const alias = { 'Department of Defence': 'Defence Portfolio', 'Department of Infrastructure, Transport, Regional Development, Communications and the Arts': 'Department of Infrastructure', 'Office of the Fair Work Ombudsman': 'Fair Work Ombudsman', "Department of Veterans' Affairs": 'Department of Veterans Affairs', 'Commonwealth Scientific and Industrial Research Organisation': 'CSIRO', 'Australian Postal Corporation': 'Australian Postal Corporation' };
const offKeys = new Map(official.map((o) => [key(o), o]));

const hit = new Map();
const named = seed.hwl.list.map((x) => {
  const o = alias[x.agency] || offKeys.get(key(x.agency));
  const on = !!(o && official.includes(o));
  if (on) { const h = hit.get(o) || { running: false }; h.running = h.running || x.running; hit.set(o, h); }
  return { agency: x.agency, contracts: x.contracts, value_aud: x.aud, running_on_day: x.running, on_official_list: on };
});
const found = official.filter((o) => hit.has(o));
const out = {
  case: {
    id: 'hwl',
    title: 'The HWL Ebsworth hack',
    hacked_on: '2023-04-28',
    official_count_on: '2023-09-18',
    official_names_on: '2023-12-21',
    summary: '',
  },
  records: { contracts: seed.contracts_public_before_hack, suppliers: seed.suppliers, buyers: seed.buyers, value_aud: seed.contract_value_aud, from: seed.first_and_last_release_used[0].slice(0, 10), to: seed.first_and_last_release_used[1].slice(0, 10) },
  score: { named: named.length, official: official.length, found: found.length, marked_live: named.filter((n) => n.running_on_day).length, live_right: named.filter((n) => n.on_official_list && n.running_on_day).length },
  named: named.sort((a, b) => b.value_aud - a.value_aud),
  official: { count: official.length, source: 'Department of Home Affairs answer to Senate Estimates question OSE23-127, as at 20 October 2023', found, not_found: official.filter((o) => !hit.has(o)) },
  others: [['Telstra', seed.telstra], ['Data#3', seed.data3], ['Australia Post', seed.auspost]].map(([supplier, r]) => ({ supplier, agencies: r.agencies, value_aud: r.aud })),
  method: seed.method,
  read_at: seed.read_at,
};
out.case.summary = `A law firm that acts for government, HWL Ebsworth, learned on 28 April 2023 that it had been hacked. The public contract records of the day before name ${out.score.named} agencies that had bought from it, ${out.score.marked_live} with a contract running on the day. The official count of affected agencies came on 18 September 2023, and the names on 21 December 2023.`;
fs.writeFileSync(path.join(root, 'data', 'hwl.json'), JSON.stringify(out));
console.log('hwl.json written | named', out.score.named, '| official', out.score.official, '| found', out.score.found, '| marked live', out.score.marked_live, '| live and on the list', out.score.live_right, '| contracts', out.records.contracts);
