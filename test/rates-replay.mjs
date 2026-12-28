// Replays the published interest rate engine against the live sources.
// Run: node test/rates-replay.mjs
// For the cases marked with a check, the test reads the same figure again by a second route (another publisher's
// copy, or the publisher's own record asked a different way) and requires the exact same number for the same day.
import { writeFileSync } from 'node:fs';
import { rateQuote, warm } from '../src/engines/rates/service.mjs';

const UA = { 'user-agent': 'backcast/0.1 (public data client)' };
const get = async (url, ms = 20000) => { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error('http ' + r.status); return r.text(); };
const fredAt = (id) => async (d) => {
  const rows = (await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`)).split(/\r?\n/).map((l) => l.split(','));
  const row = rows.find((c) => c[0] === d);
  return row && row[1] !== '' && row[1] !== '.' ? Number(row[1]) : null;
};
const treasuryAt = (field) => async (d) => {
  const xml = await get(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=${d.slice(0, 4)}${d.slice(5, 7)}`);
  for (const entry of xml.split('<m:properties>').slice(1)) {
    if (entry.includes(`<d:NEW_DATE m:type="Edm.DateTime">${d}T00:00:00</d:NEW_DATE>`)) { const m = entry.match(new RegExp(`<d:${field} m:type="Edm.Double">([\\d.]+)<`)); return m ? Number(m[1]) : null; }
  }
  return null;
};
// The New York Fed prints the target range beside each day's EFFR. EFFR for today comes out tomorrow, so the last
// EFFR day on or before the date is used (the range is set at meetings and holds between them).
const nyfedRange = (field) => async (d) => {
  const from = new Date(Date.parse(d) - 7 * 86400000).toISOString().slice(0, 10);
  const j = JSON.parse(await get(`https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${from}&endDate=${d}`));
  const r = j.refRates.filter((x) => x.effectiveDate <= d).sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : -1))[0];
  return r ? Number(r[field]) : null;
};
const nyfedTarget = nyfedRange('targetRateTo'), nyfedTargetLow = nyfedRange('targetRateFrom');
// First route that has a figure for the day.
// World Bank, one country and one year, read on its own (the engine reads every country in one call)
const wbAt = (iso, code) => async (y) => { const j = JSON.parse(await get(`https://api.worldbank.org/v2/country/${iso}/indicator/${code}?format=json&date=${y}`)); const r = (j[1] || [])[0]; return r && typeof r.value === 'number' ? r.value : null; };
const either = (...fs) => async (d) => { for (const f of fs) { try { const v = await f(d); if (v != null) return v; } catch { /* next */ } } return null; };
// The ECB service can take most of a minute, and a single day is the slowest query, so a week is asked with a long
// wait and the day's row is taken.
const ecbAt = (key) => async (d) => { const from = new Date(Date.parse(d) - 7 * 86400000).toISOString().slice(0, 10); const t = await get(`https://data-api.ecb.europa.eu/service/data/${key}?startPeriod=${from}&endPeriod=${d}&format=csvdata&detail=dataonly`, 150000); const l = t.trim().split(/\r?\n/).find((x) => x.split(',').slice(-2)[0] === d); return l ? Number(l.split(',').pop()) : null; };
const bocAt = (key) => async (d) => { const t = await get(`https://www.bankofcanada.ca/valet/observations/${key}/csv?start_date=${d}&end_date=${d}`); const l = t.trim().split(/\r?\n/).pop(); return l.startsWith(`"${d}"`) || l.startsWith(d) ? Number(l.split(',')[1].replace(/"/g, '')) : null; };
const riksAt = async (d) => { const j = JSON.parse(await get(`https://api.riksbank.se/swea/v1/Observations/SECBREPOEFF/${d}/${d}`)); return j[0] ? Number(j[0].value) : null; };
const fiscalAt = (desc) => async (d) => { const j = JSON.parse(await get(`https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?filter=record_date:eq:${d}&page%5Bsize%5D=50`)); const r = j.data.find((x) => x.security_desc === desc); return r ? Number(r.avg_interest_rate_amt) : null; };
const bcbAt = (s) => async (d) => { const br = `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`; const j = JSON.parse(await get(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${s}/dados?formato=json&dataInicial=${br}&dataFinal=${br}`)); return j[0] ? Number(j[0].valor) : null; };

// [label, query, expect]. expect: { id, check?, asOf? } for an answer, { refuse: reason } for a refusal.
// The BIS bulk file read a second way: the raw text of the country's daily row, with the cells counted from the right
// (the leading fields can hold commas, the figures never do). A blank or NaN day takes the last figure before it.
let bisRaw = null;
const bisAt = (iso) => async (d) => {
  if (!bisRaw) {
    const { listZip, readEntry } = await import('../src/lib/zip.mjs');
    const r = await fetch('https://data.bis.org/static/bulk/WS_CBPOL_csv_col.zip', { headers: UA, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('http ' + r.status);
    const bytes = Buffer.from(await r.arrayBuffer());
    const lines = readEntry(bytes, listZip(bytes)[0]).toString('utf8').split(/\r?\n/).filter(Boolean);
    bisRaw = { header: lines[0].split(','), lines };
  }
  const line = bisRaw.lines.find((l) => new RegExp(`^D,"?[^,]*"?,${iso},`).test(l));
  if (!line) return null;
  const cells = line.split(','), off = cells.length - bisRaw.header.length;
  let k = bisRaw.header.indexOf(d);
  if (k < 0) return null;
  for (let back = 0; back <= 10; back++, k--) { const c = cells[k + off]; if (c !== undefined && c !== '' && c !== 'NaN') return Number(c); }
  return null;
};
const A = (id, check, extra = {}) => ({ id, check, ...extra });
const R = (refuse) => ({ refuse });
const CASES = [
  // New York Fed
  ['SOFR', { rate: 'SOFR' }, A('us_sofr', fredAt('SOFR'))],
  ['overnight SOFR, long name', { rate: 'Secured Overnight Financing Rate' }, A('us_sofr')],
  ['30 day SOFR average', { rate: '30-day average SOFR' }, A('us_sofr_avg_30', fredAt('SOFR30DAYAVG'))],
  ['90 day SOFR, tenor in words', { rate: 'SOFR ninety day average' }, A('us_sofr_avg_90')],
  ['180 day SOFR', { rate: 'SOFR 180D avg' }, A('us_sofr_avg_180')],
  ['EFFR', { rate: 'EFFR' }, A('us_effr', fredAt('EFFR'))],
  ['fed funds rate (effective)', { rate: 'fed funds rate' }, A('us_effr')],
  ['OBFR', { rate: 'overnight bank funding rate' }, A('us_obfr', fredAt('OBFR'))],
  ['TGCR', { rate: 'TGCR' }, A('us_tgcr')],
  ['BGCR', { rate: 'broad general collateral rate' }, A('us_bgcr')],
  // Federal Reserve through FRED
  ['bank prime loan rate', { rate: 'US bank prime loan rate' }, A('us_prime', fredAt('DPRIME'))],
  ['WSJ prime', { rate: 'WSJ Prime' }, A('us_prime')],
  ['prime rate, lower case', { rate: 'prime rate' }, A('us_prime')],
  ['fed funds target range', { rate: 'federal funds target range' }, A('us_fed_target', nyfedTarget)],
  ['FOMC rate', { rate: 'FOMC rate' }, A('us_fed_target')],
  ['lower bound of the range', { rate: 'fed funds target range lower bound' }, A('us_fed_target_low', nyfedTargetLow)],
  ['discount rate', { rate: 'Fed discount rate' }, A('us_discount', fredAt('DPCREDIT'))],
  ['IORB', { rate: 'interest on reserve balances (IORB)' }, A('us_iorb')],
  ['ON RRP', { rate: 'ON RRP award rate' }, A('us_onrrp')],
  ['30 year mortgage', { rate: 'weekly 30 year fixed home loan average (PMMS)' }, A('us_mortgage_30', fredAt('MORTGAGE30US'))],
  ['15 year mortgage', { rate: '15 yr fixed mortgage rate' }, A('us_mortgage_15', fredAt('MORTGAGE15US'))],
  ['mortgage rate alone', { rate: 'mortgage rate' }, A('us_mortgage_30')],
  ['mortgage rate with a state named', { rate: '30 year fixed conventional mortgage rate in Oregon' }, A('us_mortgage_30', fredAt('MORTGAGE30US'), { ans: 'Freddie Mac publishes no figure for Oregon alone', limit: 'one national average' })],
  ['15 year mortgage, two word state', { rate: 'New Mexico 15 year fixed mortgage rate' }, A('us_mortgage_15', fredAt('MORTGAGE15US'), { ans: 'no figure for New Mexico alone' })],
  ['mortgage in a state that shares a country name', { rate: 'average 30 year fixed mortgage rate in Georgia' }, A('us_mortgage_30', fredAt('MORTGAGE30US'), { ans: 'no figure for Georgia alone' })],
  ['mortgage question in full, state named', { rate: 'mortgage rate', question: 'How high is a 30 year fixed mortgage running in Arizona this week?' }, A('us_mortgage_30', fredAt('MORTGAGE30US'), { ans: 'no figure for Arizona alone' })],
  ['card rate with a state named', { rate: 'average credit card interest rate in Texas' }, A('us_credit_card', undefined, { ans: 'the Federal Reserve publishes no figure for Texas alone', limit: 'one national average' })],
  ['a state in a question that is not about a loan stays as it was', { rate: 'New York Fed SOFR' }, A('us_sofr')],
  ['policy rate of the country Georgia is not the US state', { rate: 'policy rate in Georgia' }, R('not_covered')],
  ['lending rate of the country Georgia is still the World Bank figure', { rate: 'lending rate in Georgia 2023' }, A('wb_lending')],
  ['mortgage rate in the country Mexico is refused', { rate: 'mortgage rate in Mexico' }, R('country_not_covered')],
  ['car loan with a two word state', { rate: '48 month new car loan rate in West Virginia' }, A('us_new_car_48', undefined, { ans: 'no figure for West Virginia alone' })],
  ['10 year Treasury', { rate: '10-year Treasury yield' }, A('us_treasury_10year', treasuryAt('BC_10YEAR'))],
  ['2 year UST', { rate: '2Y UST' }, A('us_treasury_2year', treasuryAt('BC_2YEAR'))],
  ['3 month bill', { rate: '3 month T-bill rate' }, A('us_treasury_3month')],
  ['30 year bond', { rate: 'thirty year treasury bond yield' }, A('us_treasury_30year')],
  ['credit card', { rate: 'credit card interest rate' }, A('us_credit_card', fredAt('TERMCBCCALLNS'))],
  ['credit card, charged interest', { rate: 'credit card rate on accounts assessed interest' }, A('us_credit_card_assessed')],
  ['24 month personal loan', { rate: 'two year personal loan rate' }, A('us_personal_24', fredAt('TERMCBPER24NS'))],
  ['new car loan', { rate: 'new car loan rate' }, A('us_new_car_60')],
  ['72 month auto loan', { rate: '72 month new auto loan' }, A('us_new_car_72')],
  // Treasury Fiscal Data
  ['average rate on bills', { rate: 'Treasury bills average interest rate' }, A('us_avg_bills', fiscalAt('Treasury Bills'))],
  ['average rate on all debt', { rate: 'average interest rate on total interest bearing debt' }, A('us_avg_total_debt')],
  ['average the Treasury pays, no kind named', { question: 'What average rate does the US Treasury pay on what it owes, across its debt?' }, A('us_avg_total_debt')],
  ['average on Treasury securities, no kind named', { question: 'Mean interest rate on US Treasury securities last month' }, A('us_avg_total_debt')],
  ['average on marketable debt goes to marketable', { question: 'average interest rate on marketable US Treasury debt' }, A('us_avg_marketable')],
  ['a yield is still a yield', { question: 'What is the 10 year treasury yield?' }, A('us_treasury_10year')],
  // ECB, Bank of England, Bank of Canada, Riksbank, Banco Central do Brasil
  ['ECB deposit facility', { rate: 'ECB deposit facility rate' }, A('ea_deposit_facility', either(fredAt('ECBDFR'), ecbAt('FM/D.U2.EUR.4F.KR.DFR.LEV')))],
  ['ECB main refinancing', { rate: 'European Central Bank main refinancing rate' }, A('ea_main_refi', either(fredAt('ECBMRRFR'), ecbAt('FM/D.U2.EUR.4F.KR.MRR_FR.LEV')))],
  ['€STR', { rate: '€STR' }, A('ea_estr')],
  ['Bank Rate (England)', { rate: 'Bank of England Bank Rate' }, A('uk_bank_rate')],
  ['UK base rate', { rate: 'UK base rate' }, A('uk_bank_rate')],
  ['SONIA', { rate: 'SONIA' }, A('uk_sonia', fredAt('IUDSOIA'))],
  ['Bank of Canada policy rate', { rate: 'the Bank of Canada key interest rate' }, A('ca_overnight_target', bocAt('V39079'))],
  ['Canadian prime', { rate: 'prime rate charged by Canadian banks' }, A('ca_prime')],
  ['CORRA', { rate: 'CORRA' }, A('ca_corra')],
  ['Riksbank', { rate: 'Riksbank policy rate' }, A('se_policy_rate', riksAt)],
  ['Selic', { rate: 'Brazil Selic target' }, A('br_selic_target', bcbAt('432'))],
  // Past dates
  ['SOFR on a named day', { rate: 'SOFR on 2026-12-01' }, A('us_sofr', fredAt('SOFR'), { asOf: '2026-12-01' })],
  ['prime on a Sunday', { rate: 'prime rate on December 6, 2026' }, A('us_prime', null, { asOf: '2026-12-04' })],
  ['10 year on a past day', { rate: '10 year treasury yield on 1 Dec 2026' }, A('us_treasury_10year', treasuryAt('BC_10YEAR'), { asOf: '2026-12-01' })],
  ['target range in 2025', { rate: 'fed funds target range on 2025-01-15' }, A('us_fed_target', null, { asOf: '2025-01-15', value: 4.5 })],
  ['date in a separate param', { rate: 'EFFR', date: '2026-12-01' }, A('us_effr', fredAt('EFFR'), { asOf: '2026-12-01' })],
  ['month only', { rate: 'credit card rate in May 2026' }, A('us_credit_card', null, { asOf: '2026-05-01' })],
  // Whole question
  ['question only', { question: 'Where does the Freddie Mac weekly survey put the 30 year home loan rate today?' }, A('us_mortgage_30')],
  ['question, reserves in plain words', { question: 'What rate does the Fed pay on reserves?' }, A('us_iorb', fredAt('IORB'))],
  ['bills, average at the end', { rate: 'interest rate on US Treasury bills on average' }, A('us_avg_bills')],
  ['Canada Bank Rate', { rate: 'Bank of Canada Bank Rate' }, A('ca_bank_rate', bocAt('V39078'))],
  ['effective Selic', { rate: 'Selic effective annualized' }, A('br_selic_effective', bcbAt('1178'))],
  ['bad rate, good question', { rate: 'the rate', question: 'What was SOFR on 2026-12-01?' }, A('us_sofr', null, { asOf: '2026-12-01' })],
  // A kind of rate with no rate named: the usual one of that kind, and the answer says a default was taken
  ['policy rate alone', { rate: 'policy rate' }, A('us_fed_target', null, { note: /No rate or country was named/ })],
  ['interest rate alone', { rate: 'interest rate' }, A('us_fed_target', null, { note: /No rate or country was named/ })],
  ['UK interest rate', { rate: 'UK interest rate' }, A('uk_bank_rate')],
  ['euro area policy rate', { rate: 'euro area policy rate' }, A('ea_deposit_facility')],
  ['Swedish interest rate', { rate: 'Swedish interest rate' }, A('se_policy_rate')],
  ['US interest rate', { rate: 'US interest rate' }, A('us_fed_target', null, { note: /policy rate of the United States/ })],
  ['bank rate alone', { rate: 'bank rate' }, A('uk_bank_rate', null, { note: /Bank of Canada also/ })],
  ['Treasury with no term', { rate: 'Treasury yield' }, A('us_treasury_10year', treasuryAt('BC_10YEAR'), { note: /No term was named/ })],
  ['T bill with no term', { rate: 'T-bill rate' }, A('us_treasury_3month', null, { note: /No term was named/ })],
  // World Bank yearly rates, for countries and rates the table does not carry
  ['lending rate, country and year', { rate: 'Samoa, 2020: average rate banks charge on loans' }, A('wb_lending', wbAt('WSM', 'FR.INR.LEND'), { asOf: '2020' })],
  ['lending rate, latest', { rate: 'lending rate in Kenya' }, A('wb_lending', wbAt('KEN', 'FR.INR.LEND'))],
  ['deposit rate', { rate: 'deposit interest rate in Ghana in 2019' }, A('wb_deposit', wbAt('GHA', 'FR.INR.DPST'), { asOf: '2019' })],
  ['real interest rate', { rate: 'real interest rate Mexico 2020' }, A('wb_real', wbAt('MEX', 'FR.INR.RINR'), { asOf: '2020' })],
  ['World Bank style country name', { rate: 'Egypt, Arab Rep. lending interest rate 2018' }, A('wb_lending', wbAt('EGY', 'FR.INR.LEND'), { asOf: '2018' })],
  ['a covered country, yearly rate by name', { rate: 'Brazil lending interest rate 2021' }, A('wb_lending', wbAt('BRA', 'FR.INR.LEND'), { asOf: '2021' })],
  ['year after the last one held', { rate: 'India commercial bank lending rate 2031' }, A('wb_lending', null, { note: /so this is the latest figure/ })],
  ['interest rate of a country outside the table', { rate: 'interest rate in Tonga' }, A('wb_lending', null, { note: /No rate was named/ })],
  ['date in a separate param gives the year', { rate: 'lending rate in Nigeria', date: '2021-06-30' }, A('wb_lending', wbAt('NGA', 'FR.INR.LEND'), { asOf: '2021' })],
  // Central bank policy rates outside the table, from the BIS bulk file
  ['Bank of Japan', { rate: 'Bank of Japan policy rate' }, A('bis_policy_jp', bisAt('JP'))],
  ['South Africa repo', { rate: 'South Africa repo rate' }, A('bis_policy_za', bisAt('ZA'))],
  ['RBA cash rate', { rate: 'Reserve Bank of Australia cash rate target' }, A('bis_policy_au', bisAt('AU'))],
  ['SNB on a named day', { rate: 'Swiss National Bank policy rate on 3 March 2023' }, A('bis_policy_ch', bisAt('CH'), { asOf: '2023-03-03', value: 1 })],
  ['RBI, month only', { rate: 'RBI repo rate in June 2019' }, A('bis_policy_in', bisAt('IN'), { asOf: '2019-06-30', value: 5.75 })],
  ['Bank of Korea, short form and year', { rate: 'BoK base rate 2015' }, A('bis_policy_kr', bisAt('KR'), { asOf: '2015-12-31', value: 1.5 })],
  ['Norges Bank', { rate: 'Norges Bank key policy rate' }, A('bis_policy_no', bisAt('NO'))],
  ['Turkey on the day of a change', { rate: 'Turkey policy rate on 2023-08-25' }, A('bis_policy_tr', bisAt('TR'), { asOf: '2023-08-25', value: 25 })],
  ['Turkey the day before', { rate: 'Turkish policy rate on 2023-08-24' }, A('bis_policy_tr', bisAt('TR'), { asOf: '2023-08-24', value: 17.5 })],
  ['adjective, no rate named', { rate: 'Japanese interest rate' }, A('bis_policy_jp', null, { note: /No rate was named/ })],
  ['RBNZ official cash rate', { rate: 'RBNZ official cash rate' }, A('bis_policy_nz', bisAt('NZ'))],
  ['OCR in three letters', { rate: 'what is the kiwi OCR' }, A('bis_policy_nz')],
  ['PBoC', { rate: 'PBoC policy rate' }, A('bis_policy_cn', bisAt('CN'))],
  ['Banxico on a past day', { rate: 'Banxico target rate on 2024-02-15' }, A('bis_policy_mx', bisAt('MX'), { asOf: '2024-02-15' })],
  ['Bank Indonesia, month only', { rate: 'Bank Indonesia benchmark rate in March 2020' }, A('bis_policy_id', bisAt('ID'), { asOf: '2020-03-31' })],
  ['Bank of Israel', { rate: 'Bank of Israel interest rate' }, A('bis_policy_il', bisAt('IL'))],
  ['Poland on a past day', { rate: 'National Bank of Poland reference rate on 1 October 2022' }, A('bis_policy_pl', bisAt('PL'), { asOf: '2022-10-01' })],
  ['Czech National Bank, year', { rate: 'Czech National Bank repo rate 2022' }, A('bis_policy_cz', bisAt('CZ'), { asOf: '2022-12-31' })],
  ['Danmarks Nationalbank', { rate: 'Danmarks Nationalbank policy rate' }, A('bis_policy_dk', bisAt('DK'))],
  ['a Saturday takes the rate in force', { rate: 'Bank of Japan policy rate on 2026-12-19' }, A('bis_policy_jp', bisAt('JP'), { asOf: '2026-12-19' })],
  ['a rate below zero', { rate: 'Swiss National Bank policy rate on 2019-06-14' }, A('bis_policy_ch', bisAt('CH'), { asOf: '2019-06-14', value: -0.75 })],
  ['Bundesbank before the euro', { rate: 'Bundesbank policy rate in 1995' }, A('bis_policy_de', bisAt('DE'), { asOf: '1995-12-31' })],
  ['a euro country today', { rate: 'German policy rate' }, A('ea_deposit_facility', null, { note: /uses the euro/ })],
  ['a euro country on a past day', { rate: 'Bundesbank policy rate on 14 March 2012' }, A('ea_deposit_facility', either(fredAt('ECBDFR'), ecbAt('FM/D.U2.EUR.4F.KR.DFR.LEV')), { asOf: '2012-03-14', note: /uses the euro/ })],
  // The six places the table carries are answered from their own central banks, as before
  ['UK policy rate', { rate: 'Bank of England policy rate' }, A('uk_bank_rate')],
  ['Swedish policy rate', { rate: 'Sveriges Riksbank policy rate' }, A('se_policy_rate')],
  ['Brazil policy rate', { rate: 'Banco Central do Brasil Selic target rate' }, A('br_selic_target')],
  ['Canada policy rate', { rate: 'Canada overnight rate target' }, A('ca_overnight_target')],
  ['ECB policy rate', { rate: 'ECB policy rate' }, A('ea_deposit_facility')],
  // Refusals
  ['before the BIS series starts', { rate: 'policy rate in Mexico in 1990' }, R('no_value')],
  ['two central banks at once', { rate: 'Bank of Japan and Swiss National Bank policy rates' }, R('ambiguous')],
  ['a central bank the BIS does not carry', { rate: 'policy rate of the Central Bank of Nigeria' }, R('country_not_covered')],
  ['between the end of its own series and the euro', { rate: 'Croatia policy rate on 2022-11-01' }, R('no_value')],
  ['another central bank, not its policy rate', { rate: 'Bundesbank discount rate' }, R('country_not_covered')],
  ['a mortgage rate in another country', { rate: 'Japan mortgage rate' }, R('country_not_covered')],
  ['year before the first one held', { rate: 'lending interest rate in the Philippines 1975' }, R('no_value')],
  ['country with no such series', { rate: 'Germany lending interest rate' }, R('no_value')],
  ['(empty)', { rate: '' }, R('missing_rate')],
  ['(nothing)', {}, R('missing_rate')],
  ['a bare number', { rate: '11.00%' }, R('missing_rate')],
  ['term SOFR', { rate: '1 month term SOFR' }, R('need_term')],
  ['EURIBOR', { rate: '3 month EURIBOR' }, R('country_not_covered')],
  ['UK gilt yield', { rate: 'UK 10 year gilt yield' }, R('not_covered')],
  ['used car loan', { rate: 'used car loan rate' }, R('not_covered')],
  ['36 month personal loan', { rate: '36 month personal loan rate' }, R('not_covered')],
  ['nonsense', { rate: 'blorp zan quiffle' }, R('not_covered')],
  ['future day', { rate: 'SOFR on 2099-01-05' }, R('future_date')],
  ['not a real day', { rate: 'SOFR on 2026-02-30' }, R('bad_date')],
  ['before SOFR began', { rate: 'SOFR on 2017-01-03' }, R('no_value')],
];

const DASH = (s) => s.replace(/https?:\/\/\S+/g, '').replace(/\b\d{4}-\d{2}-\d{2}\b/g, '');
await warm();
const rows = [];
let pass = 0, checked = 0;
for (const [label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await rateQuote(q);
  const secs = (Date.now() - t0) / 1000;
  const b = r.body;
  const why = [];
  let raw = null;
  if (exp.refuse) {
    if (r.status === 200) why.push(`answered ${b.instrument} but should refuse`);
    else if (b.reason !== exp.refuse) why.push(`reason ${b.reason}, wanted ${exp.refuse}`);
    if (r.status !== 200 && (!b.error || /\b(error|exception|undefined|null|NaN)\b/i.test(b.error) || /\s[-\u2013\u2014]\s|\w-\w/.test(DASH(b.error)))) why.push('refusal sentence is not plain');
  } else if (r.status !== 200) why.push(`refused: ${b.error}`);
  else {
    if (Object.keys(b)[0] !== 'answer') why.push('answer is not the first key');
    for (const k of ['verdict', 'confidence', 'rate_pct', 'rate_name', 'instrument', 'country', 'as_of', 'frequency', 'publisher', 'source_name', 'source_url', 'series', 'fetched_at', 'limitations']) if (!(k in b)) why.push(`missing ${k}`);
    if (b.instrument !== exp.id) why.push(`instrument ${b.instrument}, wanted ${exp.id}`);
    if (typeof b.rate_pct !== 'number' || !(b.rate_pct >= -10 && b.rate_pct <= 100)) why.push(`rate_pct ${b.rate_pct}`);
    const yearly = String(b.instrument).startsWith('wb_');
    if (!(yearly ? /^\d{4}$/ : /^\d{4}-\d{2}-\d{2}$/).test(b.as_of)) why.push(`as_of ${b.as_of}`);
    if (exp.asOf && b.as_of !== exp.asOf) why.push(`as_of ${b.as_of}, wanted ${exp.asOf}`);
    if (exp.value != null && b.rate_pct !== exp.value) why.push(`rate ${b.rate_pct}, wanted ${exp.value}`);
    if (exp.note && !(b.limitations || []).some((l) => exp.note.test(l))) why.push(`no note like ${exp.note}`);
    if (exp.note && !(b.confidence <= 0.86)) why.push(`confidence ${b.confidence} not lowered for a default`);
    if (!b.answer.startsWith(b.verdict)) why.push('verdict is not the first sentence');
    if (exp.ans && !b.answer.includes(exp.ans)) why.push(`answer does not hold "${exp.ans}"`);
    if (exp.limit && !(b.limitations || []).join(' ').includes(exp.limit)) why.push(`no limitation saying "${exp.limit}"`);
    if (!exp.ans && /publishes no figure for/.test(b.answer)) why.push('a state caveat on a question that names no state');
    const words = b.answer.split(/\s+/).length;
    if (words > 60) why.push(`answer has ${words} words`);
    if (yearly ? !b.answer.includes(b.rate_pct.toFixed(2)) : !new RegExp(`(?<![\\d.])${String(b.rate_pct).replace('.', '\\.')}0*\\b`).test(b.answer) && !(b.range_low_pct != null)) why.push('answer does not state the rate');
    if (/\s[-\u2013\u2014]\s|\w-\w|[\u2013\u2014]/.test(DASH([b.answer, ...b.limitations].join(' ')))) why.push('dash in a sentence');
    if (!(b.confidence > 0 && b.confidence <= 1)) why.push('confidence out of range');
    if (exp.check) {
      try {
        raw = await exp.check(b.as_of);
        if (raw == null) why.push(`second route has no figure for ${b.as_of}`);
        else if (raw !== b.rate_pct) why.push(`second route says ${raw}, we said ${b.rate_pct}`);
        else checked++;
      } catch (e) { why.push(`second route failed: ${e.message}`); }
    }
  }
  const ok = why.length === 0;
  if (ok) pass++;
  rows.push({ label, q, ok, status: r.status, instrument: b.instrument || '', rate_pct: b.rate_pct ?? null, raw, as_of: b.as_of || '', reason: b.reason || '', secs, why, internal: r.internal || '', body: b });
  const shown = r.status === 200 ? `${String(b.instrument).padEnd(24)} ${String(b.rate_pct).padStart(9)} ${b.as_of}${raw != null ? ` = ${raw}` : ''}` : `${(b.reason || '').padEnd(24)}`;
  console.log(`${label.slice(0, 34).padEnd(34)} | ${ok ? 'pass' : 'FAIL'} ${r.status} | ${shown} | ${secs.toFixed(2)}s`);
  if (!ok) console.log('      ' + why.join('; '));
}
console.log(`\nSlowest ${Math.max(...rows.map((r) => r.secs)).toFixed(2)}s, average ${(rows.reduce((a, r) => a + r.secs, 0) / rows.length).toFixed(2)}s`);
console.log(`Values matched by a second route: ${checked}`);
console.log(`${pass} of ${rows.length} behaved as expected`);
writeFileSync(new URL('./rates-last-run.json', import.meta.url), JSON.stringify(rows, null, 1));
process.exitCode = pass === rows.length && checked >= 10 ? 0 : 1;
