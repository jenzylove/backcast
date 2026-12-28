// Replays the company register engine against the live registers.
// Run: node test/registry-replay.mjs
// Every case is our own wording. Expected statuses are of real companies as read on 25 Dec 2026; a company that
// changes status later will show here as a failure to look at, not a fault in the engine by itself.
import { writeFileSync } from 'node:fs';
import { companyStatus } from '../src/engines/registry/service.mjs';

// [group, label, query, expect]
// expect: { active, has (part of legal_name), id (registration_id contains), limit (text in limitations) }
//      or { refuse: reason | true }
const A = (active, has, id, extra = {}) => ({ active, has, id, ...extra });
const R = (reason = true) => ({ refuse: reason });
// A company the registers read do not hold: an answer with found false and active false that says not found and
// names the registers read. It never says inactive.
const NF = (say, extra = {}) => ({ missing: true, say, ...extra });
const CASES = [
  // Norway: Bronnoysund
  ['norway', 'number, active', { company: '923609016', jurisdiction: 'NO' }, A(true, 'EQUINOR', '923609016', { conf: 0.95 })],
  ['norway', 'number with spaces, country name', { company: '923 609 016', jurisdiction: 'Norway' }, A(true, 'EQUINOR', '923609016')],
  ['norway', 'number with a label', { company: 'Org nr 923609016', jurisdiction: 'NO' }, A(true, 'EQUINOR', '923609016')],
  ['norway', 'name, active', { company: 'Equinor ASA', jurisdiction: 'Norway' }, A(true, 'EQUINOR', '923609016', { conf: 0.9 })],
  ['norway', 'name in lower case', { company: 'equinor asa', jurisdiction: 'norway' }, A(true, 'EQUINOR', '923609016')],
  ['norway', 'jurisdiction as a demonym', { company: 'Kiwi Norge AS', jurisdiction: 'Norwegian' }, A(true, 'KIWI NORGE', '975959171')],
  ['norway', 'deleted, by number', { company: '923706038', jurisdiction: 'NO' }, A(false, 'CASTLE FILM', '923706038')],
  ['norway', 'deleted, by name (found through its LEI)', { company: 'Castle Film AS', jurisdiction: 'Norway' }, A(false, 'CASTLE FILM', '923706038')],
  ['norway', 'bankrupt, by number', { company: '919790369', jurisdiction: 'NOR' }, A(false, '123 TRANSPORT', '919790369')],
  ['norway', 'town in brackets picks one of two', { company: 'A. ÅDALEN AB (SARPSBORG)', jurisdiction: 'Norway' }, A(true, 'ÅDALEN', '934565983')],
  ['norway', 'two companies with the same name', { company: 'A. ÅDALEN AB', jurisdiction: 'NO' }, A(true, 'ÅDALEN', ' and ', { conf: 0.75 })],
  ['norway', 'name with (LEI ...)', { company: 'EQUINOR ASA (LEI OW6OFBNCKXC4US5C7523)', jurisdiction: 'Norway' }, A(true, 'EQUINOR', '923609016', { lei: 'OW6OFBNCKXC4US5C7523' })],
  ['norway', 'number that is not registered', { company: '999999018', jurisdiction: 'NO' }, NF('The number 999999018 was not found in Norway: no company with that number is in the Norwegian business register.', { conf: 0.9 })],
  ['norway', 'company that does not exist', { company: 'Zorblax Quillfeather AS', jurisdiction: 'Norway' }, NF('Zorblax Quillfeather AS was not found in Norway: no company with that exact name is in the Norwegian business register or the GLEIF global LEI index.', { conf: 0.8 })],
  // France: INSEE Sirene
  ['france', 'SIREN, active', { company: '552032534', jurisdiction: 'France' }, A(true, 'DANONE', '552032534')],
  ['france', 'SIRET with spaces', { company: '552 032 534 00703', jurisdiction: 'FR' }, A(true, 'DANONE', '552032534', { limit: 'SIRET' })],
  ['france', 'name, active', { company: 'Danone', jurisdiction: 'FR' }, A(true, 'DANONE', '552032534')],
  ['france', 'ceased, by SIREN, ISO3 code', { company: '343044475', jurisdiction: 'FRA' }, A(false, 'AGENCE CID VOYAGES', '343044475')],
  ['france', 'ceased, by name', { company: 'Agence CID Voyages', jurisdiction: 'France' }, A(false, 'AGENCE CID VOYAGES', '343044475')],
  ['france', 'company that does not exist', { company: 'Zorblax Quillfeather SAS', jurisdiction: 'France' }, NF('Zorblax Quillfeather SAS was not found in France')],
  // Finland: PRH
  ['finland', 'business ID, active', { company: '0112038-9', jurisdiction: 'Finland' }, A(true, 'Nokia', '0112038-9')],
  ['finland', 'name, active', { company: 'Nokia Oyj', jurisdiction: 'FI' }, A(true, 'Nokia', '0112038-9')],
  ['finland', 'ceased, by business ID', { company: '0283145-7', jurisdiction: 'FI' }, A(false, 'Annunen', '0283145-7')],
  ['finland', 'ceased, by name with accents', { company: 'Peltisepänliike Reijo Annunen Oy', jurisdiction: 'Finland' }, A(false, 'Annunen', '0283145-7')],
  // Czechia: ARES
  ['czechia', 'ICO, active', { company: '00177041', jurisdiction: 'Czechia' }, A(true, 'Škoda Auto', '00177041')],
  ['czechia', 'name, Czech Republic', { company: 'Škoda Auto a.s.', jurisdiction: 'Czech Republic' }, A(true, 'Škoda Auto', '00177041')],
  ['czechia', 'dissolved, by ICO', { company: '08298785', jurisdiction: 'CZ' }, A(false, 'Trifid Beta', '08298785')],
  // GLEIF: LEIs, the UK, Germany
  ['lei', 'bare LEI with a US state code', { company: '5493001KJTIIGC8Y1R12', jurisdiction: 'US-DE' }, A(true, 'Bloomberg Finance', '5493001KJTIIGC8Y1R12')],
  ['lei', 'bare LEI, no jurisdiction', { company: '5493001KJTIIGC8Y1R12' }, A(true, 'Bloomberg Finance', '5493001KJTIIGC8Y1R12')],
  ['lei', 'LEI written with a wrong check digit', { company: '5493001KJTIIGC8Y1R13', jurisdiction: 'US' }, R()],
  ['uk', 'name, United Kingdom', { company: 'Tesco PLC', jurisdiction: 'United Kingdom' }, A(true, 'TESCO PLC', '00445790', { conf: 0.9, say: 'is active in the UK Companies House register (company number 00445790)' })],
  ['uk', 'company number', { company: '00445790', jurisdiction: 'GB' }, A(true, 'TESCO PLC', '00445790', { conf: 0.95 })],
  ['uk', 'Limited written as Ltd, England', { company: 'Tesco Stores Ltd', jurisdiction: 'England' }, A(true, 'TESCO STORES', '00519500')],
  ['uk', 'inactive in the LEI index', { company: 'DEJM Limited', jurisdiction: 'UK' }, A(false, 'DEJM', 'NI727380')],
  ['uk', 'not in the LEI index', { company: 'Zorblax Quillfeather Ltd', jurisdiction: 'England and Wales' }, NF('Zorblax Quillfeather Ltd was not found in the United Kingdom: no company with that exact name is in the GLEIF global LEI index.', { conf: 0.5, limit: 'read here by company number only' })],
  // United Kingdom: Companies House by company number, and by name through the LEI record's number.
  ['uk register', 'active private company', { company: '09446231', jurisdiction: 'GB' }, A(true, 'MONZO BANK', '09446231', { conf: 0.95, say: 'MONZO BANK LIMITED is active in the UK Companies House register (company number 09446231).' })],
  ['uk register', 'number without leading zeros', { company: '445790', jurisdiction: 'United Kingdom' }, A(true, 'TESCO PLC', '00445790', { conf: 0.95 })],
  ['uk register', 'older number without zeros, UK', { company: '1000000', jurisdiction: 'UK' }, A(true, 'VURAL', '01000000')],
  ['uk register', 'number with a label, England', { company: 'Company number 09446231', jurisdiction: 'England' }, A(true, 'MONZO BANK', '09446231')],
  ['uk register', 'LLP', { company: 'OC301540', jurisdiction: 'GB' }, A(true, 'KPMG LLP', 'OC301540', { conf: 0.95 })],
  ['uk register', 'Scottish plc', { company: 'SC117119', jurisdiction: 'UK' }, A(true, 'SSE PLC', 'SC117119')],
  ['uk register', 'Scottish number, no country given', { company: 'SC090312' }, A(true, 'NATWEST MARKETS', 'SC090312')],
  ['uk register', 'Northern Irish, active', { company: 'NI010800', jurisdiction: 'GB' }, A(true, 'DB(NI) REALISATIONS', 'NI010800')],
  ['uk register', 'Northern Irish, dissolved', { company: 'NI607324', jurisdiction: 'GB' }, A(false, '9VX', 'NI607324', { say: 'is inactive: dissolved on 19 Sep 2014 (company number NI607324)' })],
  ['uk register', 'in liquidation, plc', { company: '03782379', jurisdiction: 'GB' }, A(false, 'CARILLION', '03782379', { say: 'CARILLION PLC is inactive: in liquidation (company number 03782379).' })],
  ['uk register', 'in liquidation, second plc', { company: '06091951', jurisdiction: 'United Kingdom' }, A(false, 'THOMAS COOK GROUP', '06091951', { say: 'in liquidation' })],
  ['uk register', 'dissolved private company', { company: '05563137', jurisdiction: 'GB' }, A(false, 'D JORDON', '05563137', { say: 'dissolved on 29 Jul 2014' })],
  ['uk register', 'dissolved LLP', { company: 'OC400000', jurisdiction: 'UK' }, A(false, 'S C EQUESTRIAN', 'OC400000', { say: 'dissolved on 24 Oct 2017' })],
  ['uk register', 'active, proposal to strike off says so', { company: '11000000', jurisdiction: 'GB' }, A(true, 'ATELIER WEN', '11000000', { conf: 0.85, say: 'with a proposal to strike it off the register' })],
  ['uk register', 'number the register never held', { company: '99999999', jurisdiction: 'GB' }, NF('The number 99999999 was not found in the United Kingdom: no company with that number is in the UK Companies House register.', { conf: 0.9 })],
  ['uk register', 'name, plc through its LEI number', { company: 'Barclays PLC', jurisdiction: 'UK' }, A(true, 'BARCLAYS PLC', '00048839', { conf: 0.9, say: 'is active in the UK Companies House register (company number 00048839)' })],
  ['uk register', 'name, in liquidation through its LEI number', { company: 'Interserve plc', jurisdiction: 'England' }, A(false, 'INTERSERVE', '00088456', { say: 'in liquidation' })],
  ['uk register', 'name with no LEI asks for the number', { company: 'Zorblax Quillfeather Limited', jurisdiction: 'GB' }, NF('was not found in the United Kingdom', { limit: 'Its company number would settle it' })],
  ['uk register', 'question with a number', { question: 'Is company number 09446231 in the UK still active?' }, A(true, 'MONZO BANK', '09446231')],
  ['germany', 'AG for Aktiengesellschaft', { company: 'Bayer AG', jurisdiction: 'Germany' }, A(true, 'Bayer', '549300J4U55H3WP1XT59')],
  ['germany', 'inactive in the LEI index', { company: 'Salzwedel GmbH & Co. KG', jurisdiction: 'DE' }, A(false, 'Salzwedel', '894500D95YBZA22T8P92')],
  // Read from the global LEI index alone: what the record carries beyond its entity status (events, successor, lapse).
  ['lei only', 'ACTIVE entity with a liquidation event, UK register decides', { company: 'Carillion plc', jurisdiction: 'United Kingdom' }, A(false, 'CARILLION', '03782379', { say: 'is inactive: in liquidation (company number 03782379)' })],
  ['lei only', 'name says in liquidation, event too', { company: '875500KMMBZ815XS0H29' }, A(false, 'KARPIS AG in Liquidation', '875500KMMBZ815XS0H29', { say: 'in liquidation as of 27 Aug 2025' })],
  ['lei only', 'dissolved, retired LEI', { company: 'Monarch Airlines Limited', jurisdiction: 'UK' }, A(false, 'MONARCH AIRLINES', '00907593', { say: 'dissolved on ' })],
  ['lei only', 'failed bank, dissolved', { company: 'Silicon Valley Bank', jurisdiction: 'US' }, A(false, 'Silicon Valley Bank', '0K2D5AK28E3O5CC06E35', { say: 'dissolved on 10 Mar 2023' })],
  ['lei only', 'merged away, successor named', { company: 'Credit Suisse AG', jurisdiction: 'Switzerland' }, A(false, 'CREDIT SUISSE AG', 'ANGGYXNX0JLX3X63JN86', { say: 'merged into UBS AG on 31 May 2024' })],
  ['lei only', 'merged, dissolution date kept', { company: 'Credit Suisse Group AG', jurisdiction: 'CH' }, A(false, 'CREDIT SUISSE GROUP', '549300506SI9CRFV9Z86', { say: 'merged into UBS Group AG on 12 Jun 2023' })],
  ['lei only', 'Italian company merged away', { company: '8156007225AC3AE0DF93', jurisdiction: 'Italy' }, A(false, 'ILVO', '8156007225AC3AE0DF93', { say: 'merged into CIBELE SRL' })],
  ['lei only', 'duplicate LEI follows to the real one', { company: '984500G8A9758H03FO45' }, A(true, 'WHITEHORN', '254900QYP1OF1YGTHC23', { limit: 'duplicate record' })],
  ['lei only', 'annulled LEI gives no status', { company: '657400ZX1QKC6PWXKD78' }, R('status_unknown')],
  ['lei only', 'ACTIVE but lapsed, no event recorded', { company: 'Wirecard AG', jurisdiction: 'Germany' }, A(false, 'Wirecard', '529900A8LX4KL0YUTH71', { conf: 0.7, limit: 'not renewed', say: 'Wirecard AG is inactive: Wikidata records it as closed on 3 Sep 2020' })],
  ['lei only', 'ACTIVE but lapsed, still trading, no end date', { company: '213800FD9J2IHTA7YX78' }, A(true, 'ГАЗПРОМ', '213800FD9J2IHTA7YX78', { conf: 0.65, limit: 'This LEI has lapsed', say: 'is listed as active' })],
  ['lei only', 'healthy, Switzerland', { company: 'UBS Group AG', jurisdiction: 'Switzerland' }, A(true, 'UBS Group', '549300SZJ9VS8SGXAN81', { conf: 0.8 })],
  ['lei only', 'healthy, Australia', { company: 'BHP Group Limited', jurisdiction: 'Australia' }, A(true, 'BHP GROUP', 'WZE1WSENV6JSZFK0JC28')],
  ['lei only', 'healthy, Netherlands', { company: 'ASML Holding N.V.', jurisdiction: 'Netherlands' }, A(true, 'ASML Holding', '724500Y6DUVHQD6OXN27')],
  ['lei only', 'head office, not its branch record', { company: 'Deutsche Bank AG', jurisdiction: 'Germany' }, A(true, 'DEUTSCHE BANK', '7LTWFZYICNSX8D621K86', { conf: 0.8 })],
  // A company whose first legal name on its LEI record is in another script, asked for by its English legal name.
  ['lei names', 'Japanese company asked in English', { company: 'Honda Motor Co., Ltd.', jurisdiction: 'Japan' }, A(true, 'HONDA MOTOR CO., LTD.', '549300P7ZYCQJ36CCS16', { conf: 0.8, limit: 'legal name in another language', say: 'HONDA MOTOR CO., LTD. is active in the GLEIF global LEI index (LEI 549300P7ZYCQJ36CCS16).', ans: 'registered address 2 2 3, Toranomon, 105 8404 Minato ku Tokyo, JP' })],
  ['lei names', 'second Japanese company, ISO code', { company: 'Sony Group Corporation', jurisdiction: 'JP' }, A(true, 'Sony Group Corporation', '529900R5WX9N2OI2N910', { limit: 'legal name in another language' })],
  ['lei names', 'Korean company, not its branch record', { company: 'Samsung Electronics Co., Ltd.', jurisdiction: 'South Korea' }, A(true, 'SAMSUNG ELECTRONICS', '9884007ER46L6N7EI764', { conf: 0.8 })],
  ['lei names', 'postal code keeps its own form', { company: 'Alibaba Group Holding Limited', jurisdiction: 'Cayman Islands' }, A(true, 'Alibaba Group Holding', '5493001NTNQJDH60PM02', { ans: 'KY1 1103 George Town' })],
  // The legal form written another way: in front, spelled out, with dots, in the national language, or left off the record.
  ['legal forms', 'form recorded in front, asked at the end', { company: 'Gazprom PJSC', jurisdiction: 'Russia' }, A(true, 'GAZPROM', '213800FD9J2IHTA7YX78', { conf: 0.65 })],
  ['legal forms', 'form asked short in front', { company: 'PJSC Gazprom', jurisdiction: 'RU' }, A(true, 'GAZPROM', '213800FD9J2IHTA7YX78')],
  ['legal forms', 'short form in front, recorded spelled out', { company: 'AB Volvo', jurisdiction: 'Sweden' }, A(true, 'Aktiebolaget Volvo', '549300HGV012CNC8JD22', { conf: 0.8 })],
  ['legal forms', 'dots in the form, recorded without', { company: 'Enel S.p.A.', jurisdiction: 'Italy' }, A(true, 'ENEL', 'WOCMU6HCI0OJWNPRZS33', { conf: 0.8 })],
  ['legal forms', 'form recorded in brackets with dots', { company: 'Emirates NBD Bank PJSC', jurisdiction: 'United Arab Emirates' }, A(true, 'EMIRATES NBD BANK', '54930029BCN8HF3B1286', { conf: 0.8 })],
  ['legal forms', 'form recorded in the national language', { company: 'Orlen S.A.', jurisdiction: 'Poland' }, A(true, 'ORLEN', '259400VVMM70CQREJT74', { conf: 0.8 })],
  ['legal forms', 'Turkish form with dotted letters', { company: 'Koç Holding A.Ş.', jurisdiction: 'Turkey' }, A(true, 'KOÇ HOLD', null, { conf: 0.8 })],
  ['legal forms', 'record with no status beside the real one', { company: 'Naspers Limited', jurisdiction: 'South Africa' }, A(true, 'NASPERS', '21380044BQ8812EEKT59', { conf: 0.7, limit: 'without the legal form given' })],
  ['legal forms', 'national register holds the name without its form', { company: 'LVMH Moët Hennessy Louis Vuitton SE', jurisdiction: 'France' }, A(true, 'LVMH MOET HENNESSY LOUIS VUITTON', '775670417', { conf: 0.7, limit: 'without the legal form given' })],
  ['legal forms', 'two forms asked, none on the record', { company: 'Anheuser-Busch InBev SA/NV', jurisdiction: 'Belgium' }, A(true, 'ANHEUSER-BUSCH INBEV', '5493008H3828EMEXB082', { conf: 0.7 })],
  ['legal forms', 'short name at the end of the registered name', { company: 'Petrobras', jurisdiction: 'Brazil' }, A(true, 'PETROLEO BRASILEIRO', '5493000J801JZRCMFE49', { conf: 0.7, limit: 'part of this company\'s registered name' })],
  ['legal forms', 'legal name asked, record adds the short name', { company: 'Petróleo Brasileiro S.A.', jurisdiction: 'Brazil' }, A(true, 'PETROLEO BRASILEIRO', '5493000J801JZRCMFE49', { conf: 0.7 })],
  ['legal forms', 'made up name with a form in front stays not found', { company: 'PJSC Zorblax Quillfeather', jurisdiction: 'Russia' }, NF('PJSC Zorblax Quillfeather was not found in Russia')],
  ['lei only', 'healthy, by LEI', { company: 'LEI 549300SZJ9VS8SGXAN81' }, A(true, 'UBS Group', '549300SZJ9VS8SGXAN81', { conf: 0.85 })],
  ['germany', 'uncovered register, no LEI', { company: 'Zorblax Quillfeather GmbH', jurisdiction: 'Germany' }, NF('Zorblax Quillfeather GmbH was not found in Germany: no company with that exact name is in the GLEIF global LEI index.', { conf: 0.6, limit: 'The national register of Germany is not read here' })],
  ['not found', 'made up US company in a named state', { company: 'Zorblax Quillfeather Holdings Ltd', jurisdiction: 'US-DE' }, NF('Zorblax Quillfeather Holdings Ltd was not found in Delaware, United States: no company with that exact name is in the GLEIF global LEI index or the SEC filer list.', { conf: 0.6, limit: 'US state registers are not read here' })],
  ['not found', 'made up company, country with no register read', { company: 'Zorblax Quillfeather KK', jurisdiction: 'Japan' }, NF('Zorblax Quillfeather KK was not found in Japan', { limit: 'The national register of Japan is not read here' })],
  ['not found', 'LEI that passes its check but has no record', { company: '529900ZZZZQQ77XX0079' }, NF('The LEI 529900ZZZZQQ77XX0079 was not found: the GLEIF global LEI index holds no record with that identifier.', { conf: 0.9 })],
  // United States
  ['us', 'ten digit CIK', { company: '0001652044', jurisdiction: 'US' }, A(true, 'Alphabet', '0001652044', { lei: '5493006MHB84DD0ZWV18' })],
  ['us', 'short CIK with a label', { company: 'CIK 1018724', jurisdiction: 'United States' }, A(true, 'Amazon', '0001018724')],
  ['us', 'state written as a name', { company: 'Edison International', jurisdiction: 'California' }, A(true, 'Edison International', '549300I7ROF15MAEVP56')],
  ['us', 'state as a subdivision code', { company: 'Microsoft Corporation', jurisdiction: 'US-WA' }, A(true, 'MICROSOFT', 'INR2EJN1ERAN0W5ZP974')],
  ['us', 'wrong state is said plainly', { company: 'Microsoft Corp', jurisdiction: 'Delaware' }, A(true, 'MICROSOFT', 'INR2EJN1ERAN0W5ZP974', { limit: 'not Delaware' })],
  ['us', 'inactive, brackets inside the name', { company: 'AltaGas Services (U.S.) Inc.', jurisdiction: 'Delaware' }, A(false, 'AltaGas', '254900QZ31GL5BE1JJ35')],
  ['us', 'SEC filer with no LEI', { company: '2083632', jurisdiction: 'USA' }, A(true, 'Octave', '0002083632', { limit: 'filing activity' })],
  // the whole request in question only
  ['question', 'is it still active', { question: 'Is EQUINOR ASA still active in Norway?' }, A(true, 'EQUINOR', '923609016')],
  ['question', 'place in brackets', { question: 'Look up the registry record for Nokia Oyj (Finland).' }, A(true, 'Nokia', '0112038-9')],
  ['question', 'country word inside the name', { question: 'Is Bank of America Corporation registered in the United States?' }, A(true, 'BANK OF AMERICA', '9DJT3UXIJIZJI4WXO774')],
  ['question', 'quoted name, ISO code', { question: 'What is the registration status of "Kiwi Norge AS" in NO?' }, A(true, 'KIWI NORGE', '975959171')],
  ['question', 'good standing wording', { question: 'Is Deutsche Telekom AG in good standing in Germany?' }, A(true, 'Deutsche Telekom', '549300V9QSIG4WX4GJ96')],
  ['question', 'number in the question', { question: 'Is the company with SIREN 343044475 in France still active?' }, A(false, 'AGENCE CID VOYAGES', '343044475')],
  ['question', 'messy company, good question', { company: 'the one in Stavanger', jurisdiction: 'Norway', question: 'Is Equinor ASA active in Norway?' }, A(true, 'EQUINOR', '923609016')],
  // nothing usable, or not enough
  ['refuse', 'nothing at all', {}, R('missing_company')],
  ['refuse', 'jurisdiction only', { jurisdiction: 'Norway' }, R('missing_company')],
  ['refuse', 'punctuation only', { company: '???', jurisdiction: 'NO' }, R('missing_company')],
  ['refuse', 'name with no country', { company: 'Zorblax Quillfeather AS' }, R('need_country')],
];

const WORDS = (s) => s.split(/\s+/).filter(Boolean).length;
const rows = [];
let pass = 0;
const t00 = Date.now();
for (const [group, label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await companyStatus(q);
  const secs = (Date.now() - t0) / 1000;
  const b = r.body;
  const why = [];
  if (exp.refuse) {
    if (r.status === 200) why.push(`answered but should refuse: ${b.answer}`);
    else if (exp.refuse !== true && b.reason !== exp.refuse) why.push(`reason ${b.reason}, wanted ${exp.refuse}`);
    if (r.status !== 200) {
      if (!b.error || /\b(error|exception|undefined|null|NaN)\b/i.test(b.error) || /\d{3}/.test(b.error.replace(/\d{4}-\d{2}-\d{2}/g, ''))) why.push('refusal sentence is not plain');
      if ('active' in b) why.push('a refusal carries an active verdict');
      const typed = [q.company, q.question].filter((x) => x && x.length > 3);
      if (typed.some((x) => b.error.includes(x))) why.push('refusal echoes the request');
    }
  } else if (r.status !== 200) why.push(`refused: ${b.error} (${r.internal})`);
  else if (exp.missing) {
    if (b.found !== false) why.push(`found is ${b.found}, wanted false`);
    if (b.active !== false) why.push(`active is ${b.active}, wanted the JSON boolean false`);
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    if (!b.verdict.includes(exp.say)) why.push(`first sentence does not say "${exp.say}": ${b.verdict}`);
    if (!/\bwas not found\b/.test(b.verdict)) why.push('first sentence does not say not found');
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    if (/\b(?:is|are|was)\s+(?:listed as\s+)?(?:active|inactive)\b|\bdissolved\b|\bstruck off\b/i.test(b.answer)) why.push('a not found answer gives a status');
    if (b.legal_name !== null || b.registration_id !== null) why.push('a not found answer carries a name or a number of a record');
    if (!Array.isArray(b.records) || b.records.length) why.push('a not found answer carries records');
    if (!b.limitations.some((l) => /Not found is not a status/.test(l))) why.push('no note that not found is not a status');
    if (exp.limit && !b.limitations.join(' ').includes(exp.limit)) why.push(`no limitation saying "${exp.limit}"`);
    if (exp.conf && b.confidence !== exp.conf) why.push(`confidence ${b.confidence}, wanted ${exp.conf}`);
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    if (!/^https:\/\//.test(b.source_url)) why.push('source_url is not a link');
    if (WORDS(b.answer) > 60) why.push(`answer has ${WORDS(b.answer)} words`);
    if (/\s[-\u2013\u2014]\s|[A-Za-z][\u2013\u2014-][A-Za-z]/.test([b.answer, ...b.limitations].join(' '))) why.push('dash in a sentence');
    if (/\b(error|exception|undefined|null|NaN)\b/i.test(b.answer)) why.push('answer is not plain');
  } else {
    if (b.found !== true) why.push(`found is ${b.found}, wanted true`);
    for (const k of ['answer', 'verdict', 'confidence', 'legal_name', 'registration_id', 'active', 'jurisdiction', 'registered_address', 'incorporated', 'status_text', 'registry_name', 'as_of', 'source_name', 'source_url', 'fetched_at', 'records', 'limitations']) if (!(k in b)) why.push(`missing ${k}`);
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    if (typeof b.active !== 'boolean') why.push('active is not a JSON boolean');
    if (b.active !== exp.active) why.push(`active ${b.active}, wanted ${exp.active}`);
    if (exp.has && !String(b.legal_name).toLowerCase().includes(exp.has.toLowerCase())) why.push(`legal_name "${b.legal_name}" does not hold ${exp.has}`);
    if (exp.id && !String(b.registration_id).includes(exp.id)) why.push(`registration_id ${b.registration_id}, wanted ${exp.id}`);
    if (exp.lei && b.lei !== exp.lei) why.push(`lei ${b.lei}, wanted ${exp.lei}`);
    if (exp.conf && b.confidence !== exp.conf) why.push(`confidence ${b.confidence}, wanted ${exp.conf}`);
    if (exp.limit && !b.limitations.join(' ').includes(exp.limit)) why.push(`no limitation saying "${exp.limit}"`);
    if (exp.say && !b.verdict.includes(exp.say)) why.push(`first sentence does not say "${exp.say}"`);
    if (exp.ans && !b.answer.includes(exp.ans)) why.push(`answer does not hold "${exp.ans}"`);
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    // The answer holds what was asked and nothing more: no confidence words, no filing commentary, one identifier.
    if (/\b(confiden\w*|probabl\w*|likely|filed|filing|Form \d|disagree\w*|however)\b/i.test(b.answer)) why.push('answer carries commentary');
    const ids = b.answer.match(/\b[A-Z0-9]{18}\d{2}\b/g) || [];
    if (ids.length > 1 + (b.answer.match(/ and [A-Z0-9]{18}\d{2}/g) || []).length) why.push('answer carries a second identifier');
    // The answer leads with the fact: the company and whether it is active.
    const lead = b.verdict.slice(0, 160);
    if (!/\bis (?:listed as )?(?:active|inactive)\b|\ball are (?:active|inactive)\b/.test(lead)) why.push('answer does not lead with the status');
    if (b.active && /\binactive\b/.test(b.verdict)) why.push('active answer says inactive');
    if (!b.active && !/\binactive\b/.test(b.verdict)) why.push('inactive answer does not say inactive');
    if (WORDS(b.answer) > 60) why.push(`answer has ${WORDS(b.answer)} words`);
    // No dash between words in our own text. Register names, numbers and codes keep their own characters.
    let own = [b.answer, ...b.limitations].join(' ');
    for (const rec of b.records || []) for (const x of [rec.legal_name, rec.registration_id, rec.national_id]) if (x) own = own.split(x).join(' ');
    for (const x of [b.legal_name, b.lei, b.registration_id]) if (x) own = own.split(String(x)).join(' ');
    if (/\s[-\u2013\u2014]\s|[A-Za-z][\u2013\u2014-][A-Za-z]/.test(own.replace(/\d{4}-\d{2}-\d{2}/g, ''))) why.push('dash in a sentence');
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    if (!/^https:\/\//.test(b.source_url)) why.push('source_url is not a link');
    if (!Array.isArray(b.records) || !b.records.length) why.push('no records');
  }
  // Speed: under 1.5 s for an identifier and 3 s for a name, after the first read of a source; 5 s is the hard cap.
  if (secs > 5) why.push(`slow ${secs.toFixed(2)}s`);
  const ok = why.length === 0;
  if (ok) pass++;
  rows.push({ group, label, q, ok, status: r.status, active: b.active ?? null, legal_name: b.legal_name || '', registration_id: b.registration_id || '', reason: b.reason || '', confidence: b.confidence ?? null, secs, why, internal: r.internal || '', body: b });
  const shown = r.status === 200 ? `${String(b.active).padEnd(5)} ${String(b.legal_name).slice(0, 34).padEnd(34)} ${String(b.registration_id).slice(0, 22).padEnd(22)} ${String(b.confidence).padEnd(4)}` : `${(b.reason || '').padEnd(63)} ${''.padEnd(4)}`;
  console.log(`${group.padEnd(9)} | ${label.slice(0, 40).padEnd(40)} | ${ok ? 'pass' : 'FAIL'} ${r.status} | ${shown} | ${secs.toFixed(2)}s`);
  if (!ok) console.log('      ' + why.join('; '));
}

// ---- second route: the raw register records, read again here and compared field by field ----
const H = { headers: { 'user-agent': 'backcast/0.1 (public data client)', accept: 'application/json' } };
const jget = async (u) => { const r = await fetch(u, H); return r.json(); };
const rowOf = (lbl) => rows.find((r) => r.label === lbl);
let secondOk = 0, secondAll = 0;
async function second(label, fn) {
  secondAll++;
  let line;
  try {
    const { ours, raw, url } = await fn();
    const bad = Object.keys(raw).filter((k) => String(ours[k]) !== String(raw[k]));
    if (!bad.length) secondOk++;
    line = `${bad.length ? 'FAIL' : 'pass'} | ${Object.keys(raw).map((k) => `${k} ours ${ours[k]} raw ${raw[k]}`).join('; ')} | ${url}`;
  } catch (e) { line = `FAIL | ${e.message}`; }
  console.log(`second route | ${label.padEnd(30)} | ${line}`);
}
const ours = (lbl) => { const b = rowOf(lbl).body; return { name: b.legal_name, id: b.registration_id, active: b.active }; };
await second('Norway 923609016', async () => {
  const u = 'https://data.brreg.no/enhetsregisteret/api/enheter/923609016'; const j = await jget(u);
  return { ours: ours('number, active'), raw: { name: j.navn, id: j.organisasjonsnummer, active: !j.slettedato && !j.konkurs && !j.underAvvikling }, url: u };
});
await second('Norway 923706038 (deleted)', async () => {
  const u = 'https://data.brreg.no/enhetsregisteret/api/enheter/923706038'; const j = await jget(u);
  return { ours: ours('deleted, by number'), raw: { name: j.navn, id: j.organisasjonsnummer, active: !j.slettedato }, url: u };
});
await second('Norway Sarpsborg town pick', async () => {
  const u = 'https://data.brreg.no/enhetsregisteret/api/enheter/934565983'; const j = await jget(u);
  const o = ours('town in brackets picks one of two');
  return { ours: { ...o, town: 'SARPSBORG' }, raw: { name: j.navn, id: j.organisasjonsnummer, active: !j.slettedato, town: j.forretningsadresse.kommune }, url: u };
});
await second('France 552032534', async () => {
  const u = 'https://recherche-entreprises.api.gouv.fr/search?q=552032534'; const r = (await jget(u)).results.find((x) => x.siren === '552032534');
  return { ours: ours('SIREN, active'), raw: { name: r.nom_raison_sociale, id: r.siren, active: r.etat_administratif === 'A' }, url: u };
});
await second('France 343044475 (ceased)', async () => {
  const u = 'https://recherche-entreprises.api.gouv.fr/search?q=343044475'; const r = (await jget(u)).results.find((x) => x.siren === '343044475');
  return { ours: ours('ceased, by name'), raw: { name: r.nom_raison_sociale, id: r.siren, active: r.etat_administratif === 'A' }, url: u };
});
await second('Finland 0112038-9', async () => {
  const u = 'https://avoindata.prh.fi/opendata-ytj-api/v3/companies?businessId=0112038-9'; const c = (await jget(u)).companies[0];
  return { ours: ours('business ID, active'), raw: { name: c.names.find((n) => n.type === '1' && !n.endDate).name, id: c.businessId.value, active: !c.endDate }, url: u };
});
await second('Finland 0283145-7 (ceased)', async () => {
  const u = 'https://avoindata.prh.fi/opendata-ytj-api/v3/companies?businessId=0283145-7'; const c = (await jget(u)).companies[0];
  return { ours: ours('ceased, by name with accents'), raw: { name: c.names.find((n) => n.type === '1').name, id: c.businessId.value, active: !c.endDate }, url: u };
});
await second('Czechia 00177041', async () => {
  const u = 'https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/00177041'; const j = await jget(u);
  return { ours: ours('name, Czech Republic'), raw: { name: j.obchodniJmeno, id: j.ico, active: !j.datumZaniku }, url: u };
});
await second('Czechia 08298785 (dissolved)', async () => {
  const u = 'https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty-ros/08298785'; const z = (await jget(u)).zaznamy[0];
  const o = ours('dissolved, by ICO');
  return { ours: { id: o.id, active: o.active }, raw: { id: z.ico, active: z.stavSubjektu !== 'ZANIKLY' }, url: u };
});
await second('GLEIF Bloomberg LEI', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/5493001KJTIIGC8Y1R12'; const e = (await jget(u)).data.attributes.entity;
  return { ours: ours('bare LEI, no jurisdiction'), raw: { name: e.legalName.name, id: '5493001KJTIIGC8Y1R12', active: e.status === 'ACTIVE' }, url: u };
});
await second('GLEIF Tesco by UK number', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records?filter[entity.registeredAs]=00445790&filter[entity.jurisdiction]=GB'; const d = (await jget(u)).data[0];
  return { ours: ours('company number'), raw: { name: d.attributes.entity.legalName.name, id: d.attributes.entity.registeredAs, active: d.attributes.entity.status === 'ACTIVE' }, url: u };
});
await second('GLEIF DEJM (inactive)', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/213800YW1SEX48DBW738'; const e = (await jget(u)).data.attributes.entity;
  return { ours: ours('inactive in the LEI index'), raw: { name: e.legalName.name, id: e.registeredAs, active: e.status === 'ACTIVE' }, url: u };
});
// The UK register, read again here from the raw record (dates there are DD/MM/YYYY).
const ukRaw = async (n) => (await jget(`https://data.companieshouse.gov.uk/doc/company/${n}.json`)).primaryTopic;
for (const [lbl, n, ex] of [['active private company', '09446231', true], ['LLP', 'OC301540', true], ['Scottish plc', 'SC117119', true], ['in liquidation, plc', '03782379', false], ['dissolved private company', '05563137', false], ['Northern Irish, dissolved', 'NI607324', false], ['name, plc through its LEI number', '00048839', true]]) {
  await second(`UK register ${n}`, async () => {
    const t = await ukRaw(n); const o = ours(lbl);
    return { ours: o, raw: { name: t.CompanyName, id: t.CompanyNumber, active: ex && t.CompanyStatus.startsWith('Active') }, url: `https://data.companieshouse.gov.uk/doc/company/${n}.json` };
  });
}
// The LEI only cases: the event, the successor and the lapse are read from the raw record and set against ours.
const lastEvent = (e, type) => (e.eventGroups || []).flatMap((g) => g.events).filter((x) => x.type === type).sort((a, b) => (a.recordedDate < b.recordedDate ? 1 : -1))[0];
const oursLei = (lbl) => { const b = rowOf(lbl).body; return { name: b.legal_name, id: b.registration_id, active: b.active, said: b.verdict }; };
await second('GLEIF Carillion (liquidation)', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/6SNZTEXLR1M5211YYB89'; const e = (await jget(u)).data.attributes.entity;
  const ev = lastEvent(e, 'LIQUIDATION'); const o = oursLei('ACTIVE entity with a liquidation event, UK register decides');
  return { ours: { name: o.name, id: o.id, active: o.active }, raw: { name: e.legalName.name, id: e.registeredAs, active: !(ev && ev.status === 'IN_PROGRESS') }, url: u };
});
await second('GLEIF Silicon Valley Bank', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/0K2D5AK28E3O5CC06E35'; const e = (await jget(u)).data.attributes.entity;
  const ev = lastEvent(e, 'DISSOLUTION'); const o = oursLei('failed bank, dissolved');
  return { ours: { ...o, event: o.said.includes('dissolved on 10 Mar 2023') ? 'DISSOLUTION COMPLETED 2023-03-10' : 'none' }, raw: { name: e.legalName.name, id: '0K2D5AK28E3O5CC06E35', active: e.status === 'ACTIVE', event: `${ev.type} ${ev.status} ${ev.effectiveDate.slice(0, 10)}` }, url: u };
});
await second('GLEIF Credit Suisse AG merger', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/ANGGYXNX0JLX3X63JN86'; const e = (await jget(u)).data.attributes.entity;
  const s = (await jget(`https://api.gleif.org/api/v1/lei-records/${e.successorEntity.lei}`)).data.attributes.entity.legalName.name;
  const o = oursLei('merged away, successor named');
  return { ours: { ...o, successor: o.said.includes(`merged into ${s} `) ? s : 'not named' }, raw: { name: e.legalName.name, id: 'ANGGYXNX0JLX3X63JN86', active: e.status === 'ACTIVE', successor: s }, url: u };
});
await second('GLEIF KARPIS (in liquidation)', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/875500KMMBZ815XS0H29'; const e = (await jget(u)).data.attributes.entity;
  const ev = lastEvent(e, 'LIQUIDATION');
  return { ours: oursLei('name says in liquidation, event too'), raw: { name: e.legalName.name, id: '875500KMMBZ815XS0H29', active: !(ev && ev.status === 'IN_PROGRESS') }, url: u };
});
// A lapsed record that says ACTIVE: the Wikidata item with that exact LEI is read again here, and an end date there
// means not active.
const wdEnd = async (lei) => {
  const q = `SELECT ?end WHERE { ?item wdt:P1278 "${lei}" . OPTIONAL { ?item wdt:P576 ?end } }`;
  const j = await jget(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`);
  return (j.results.bindings.find((b) => b.end) || {}).end?.value?.slice(0, 10) || 'none';
};
await second('GLEIF Wirecard (lapsed, ended)', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/529900A8LX4KL0YUTH71'; const a = (await jget(u)).data.attributes; const e = a.entity;
  const o = oursLei('ACTIVE but lapsed, no event recorded'); const b = rowOf('ACTIVE but lapsed, no event recorded').body;
  const end = await wdEnd('529900A8LX4KL0YUTH71');
  return { ours: { name: o.name, id: o.id, active: o.active, lei: b.limitations.some((l) => l.includes('not renewed')) ? 'LAPSED' : 'not said', end: (b.status_text.match(/Wikidata end date (\S+)/) || [])[1] || 'none' }, raw: { name: e.legalName.name, id: '529900A8LX4KL0YUTH71', active: e.status === 'ACTIVE' && !(e.eventGroups || []).length && !e.expiration.date && end === 'none', lei: a.registration.status, end }, url: u };
});
await second('GLEIF Gazprom (lapsed, trading)', async () => {
  const u = 'https://api.gleif.org/api/v1/lei-records/213800FD9J2IHTA7YX78'; const a = (await jget(u)).data.attributes; const e = a.entity;
  const o = oursLei('ACTIVE but lapsed, still trading, no end date');
  const end = await wdEnd('213800FD9J2IHTA7YX78');
  return { ours: { name: o.name, active: o.active, lei: rowOf('ACTIVE but lapsed, still trading, no end date').body.limitations.some((l) => l.startsWith('This LEI has lapsed')) ? 'LAPSED' : 'not said' }, raw: { name: e.legalName.name, active: e.status === 'ACTIVE' && end === 'none', lei: a.registration.status }, url: u };
});
await second('SEC Alphabet CIK', async () => {
  const u = 'https://data.sec.gov/submissions/CIK0001652044.json'; const j = await jget(u);
  const o = ours('ten digit CIK');
  const g = (await jget('https://api.gleif.org/api/v1/lei-records/5493006MHB84DD0ZWV18')).data.attributes.entity;
  return { ours: o, raw: { name: j.name, id: `CIK ${j.cik}`, active: g.status === 'ACTIVE' }, url: u };
});

const answered = rows.filter((r) => r.status === 200);
const idRows = rows.filter((r) => /number|ID|ICO|SIREN|SIRET|LEI|CIK/.test(r.label));
console.log(`\nSlowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s, identifier cases average ${(idRows.reduce((a, r) => a + r.secs, 0) / idRows.length).toFixed(2)}s, whole run ${((Date.now() - t00) / 1000).toFixed(0)}s`);
console.log(`Answered ${answered.length}, refused ${rows.length - answered.length}`);
console.log(`Second route checks: ${secondOk} of ${secondAll}`);
console.log(`${pass} of ${rows.length} behaved as expected`);
if (process.env.REGISTRY_SAVE_RUN) writeFileSync(process.env.REGISTRY_SAVE_RUN, JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length && secondOk === secondAll ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 200).unref();
