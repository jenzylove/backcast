// Replays the macro indicator engine against the live World Bank API.
// Run: node test/macro-replay.mjs
// "check" cases fetch the raw World Bank record a second way (date= or mrnev=1) and compare to the field.
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { macroIndicator, warm, warmFinished, memoryReport } from '../src/engines/macro/service.mjs';
import { dropMemory } from '../src/engines/macro/data.mjs';
import { CACHE_DIR } from '../src/lib/http.mjs';

const WB = (iso, code, year) => `https://api.worldbank.org/v2/country/${iso}/indicator/${code}?format=json&${year ? `date=${year}` : 'mrnev=1'}`;
async function raw(iso, code, year) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(WB(iso, code, year), { signal: AbortSignal.timeout(10000) });
      const j = await res.json();
      const row = (j[1] || []).find((r) => typeof r.value === 'number');
      return row ? { value: row.value, year: +row.date } : null;
    } catch { /* retry */ }
  }
  return null;
}
const U = 'SL.UEM.TOTL.ZS', I = 'FP.CPI.TOTL.ZG', G = 'NY.GDP.MKTP.KD.ZG', D = 'GC.DOD.TOTL.GD.ZS';
const ok = (extra = {}) => ({ ok: true, ...extra });
const no = (reason, has) => ({ ok: false, reason, has });
// [label, query, expectation]  expectation.check = [iso, code, year|null] for a raw comparison
const CASES = [
  ['network shape, Nigeria 2023', { indicator: 'unemployment rate', country: 'Nigeria', year: '2023' }, ok({ code: 'NGA', year: 2023, latest: false, check: ['NGA', U, 2023] })],
  ['latest, Nigeria', { indicator: 'unemployment rate', country: 'Nigeria' }, ok({ code: 'NGA', latest: true, check: ['NGA', U, null] })],
  ['ISO3 code', { indicator: 'unemployment rate', country: 'KEN', year: '2019' }, ok({ code: 'KEN', year: 2019, check: ['KEN', U, 2019] })],
  ['ISO3 lower case', { indicator: 'unemployment rate', country: 'zaf', year: '2015' }, ok({ code: 'ZAF', year: 2015, check: ['ZAF', U, 2015] })],
  ['ISO2 code', { indicator: 'unemployment rate', country: 'NG', year: '2010' }, ok({ code: 'NGA', year: 2010 })],
  ['mixed case name', { indicator: 'Unemployment Rate', country: 'gHaNa', year: '2021' }, ok({ code: 'GHA', year: 2021, check: ['GHA', U, 2021] })],
  ['United States alias', { indicator: 'unemployment rate', country: 'USA', year: '2020' }, ok({ code: 'USA', year: 2020, check: ['USA', U, 2020] })],
  ['America word', { indicator: 'unemployment rate', country: 'America', year: '2009' }, ok({ code: 'USA', year: 2009 })],
  ['UK', { indicator: 'unemployment rate', country: 'UK', year: '2012' }, ok({ code: 'GBR', year: 2012 })],
  ['South Korea', { indicator: 'unemployment rate', country: 'South Korea', year: '2018' }, ok({ code: 'KOR', year: 2018 })],
  ['Ivory Coast', { indicator: 'unemployment rate', country: 'Ivory Coast', year: '2017' }, ok({ code: 'CIV', year: 2017 })],
  ['name with accent', { indicator: 'unemployment rate', country: 'Côte d’Ivoire', year: '2017' }, ok({ code: 'CIV', year: 2017 })],
  ['Turkey', { indicator: 'unemployment rate', country: 'Turkey', year: '2022' }, ok({ code: 'TUR', year: 2022 })],
  ['Nigerian demonym', { indicator: 'unemployment rate', country: 'Nigerian', year: '2022' }, ok({ code: 'NGA', year: 2022 })],
  ['Niger is not Nigeria', { indicator: 'unemployment rate', country: 'Niger', year: '2022' }, ok({ code: 'NER', year: 2022 })],
  ['Guinea Bissau', { indicator: 'unemployment rate', country: 'Guinea-Bissau', year: '2019' }, ok({ code: 'GNB', year: 2019 })],
  ['name with extra words', { indicator: 'unemployment rate', country: 'the country of Brazil', year: '2014' }, ok({ code: 'BRA', year: 2014, check: ['BRA', U, 2014] })],
  ['World aggregate', { indicator: 'unemployment rate', country: 'World', year: '2019' }, ok({ code: 'WLD', year: 2019, check: ['WLD', U, 2019] })],
  ['group by code', { indicator: 'unemployment rate', country: 'EUU', year: '2016' }, ok({ code: 'EUU', year: 2016 })],
  ['region by name', { indicator: 'unemployment rate', country: 'Sub-Saharan Africa', year: '2018' }, ok({ code: 'SSF', year: 2018, check: ['SSF', U, 2018] })],
  ['first year 1991', { indicator: 'unemployment rate', country: 'Germany', year: '1991' }, ok({ code: 'DEU', year: 1991, check: ['DEU', U, 1991] })],
  ['year as a number', { indicator: 'unemployment rate', country: 'India', year: 2021 }, ok({ code: 'IND', year: 2021, check: ['IND', U, 2021] })],
  ['whole question only', { question: 'What was the unemployment rate in Spain in 2013?' }, ok({ code: 'ESP', year: 2013, check: ['ESP', U, 2013] })],
  ['question, latest', { question: 'What is the latest unemployment rate for Japan?' }, ok({ code: 'JPN', latest: true })],
  ['question beside params', { indicator: 'unemployment rate', country: 'Peru', year: '2016', question: 'unemployment rate Peru 2016' }, ok({ code: 'PER', year: 2016 })],
  ['empty indicator defaults', { country: 'Chile', year: '2017' }, ok({ code: 'CHL', year: 2017, code2: U })],
  ['bare country, no indicator', { country: 'Mexico' }, ok({ code: 'MEX', latest: true })],
  ['inflation by indicator', { indicator: 'inflation', country: 'Argentina', year: '2022' }, ok({ code: 'ARG', year: 2022, series: I, check: ['ARG', I, 2022] })],
  ['CPI inflation', { indicator: 'CPI inflation', country: 'Turkey', year: '2023' }, ok({ code: 'TUR', year: 2023, series: I, check: ['TUR', I, 2023] })],
  ['GDP growth', { indicator: 'GDP growth', country: 'India', year: '2021' }, ok({ code: 'IND', year: 2021, series: G, check: ['IND', G, 2021] })],
  ['negative GDP growth', { indicator: 'GDP growth', country: 'Sub-Saharan Africa', year: '2020' }, ok({ code: 'SSF', year: 2020, series: G, negative: true })],
  ['government debt', { indicator: 'government debt', country: 'Brazil', year: '2022' }, ok({ code: 'BRA', year: 2022, series: D, check: ['BRA', D, 2022] })],
  ['debt, latest', { indicator: 'government debt', country: 'United States' }, ok({ code: 'USA', latest: true, series: D, check: ['USA', D, null] })],
  ['inflation from the question', { question: 'What was the inflation rate in Kenya in 2021?' }, ok({ code: 'KEN', year: 2021, series: I })],
  ['growth from the question', { question: 'GDP growth in Ghana in 2019' }, ok({ code: 'GHA', year: 2019, series: G })],
  ['ISO code in the question', { question: 'unemployment rate in EGY 2018' }, ok({ code: 'EGY', year: 2018 })],
  ['no value, year too early', { indicator: 'unemployment rate', country: 'Nigeria', year: '1985' }, no('no_value_year', '1991 to 2025')],
  ['no value, 1960', { indicator: 'unemployment rate', country: 'Germany', year: '1960' }, no('no_value_year', '1991 to')],
  ['year not published yet', { indicator: 'unemployment rate', country: 'Kenya', year: '2090' }, ok({ code: 'KEN', beyond: 2090, check: ['KEN', U, null] })],
  ['no value, debt gap', { indicator: 'government debt', country: 'Nigeria', year: '2010' }, no('no_value', null)],
  ['no debt record at all', { indicator: 'government debt', country: 'Japan' }, no('no_value', null)],
  ['indicator not covered', { indicator: 'population', country: 'Nigeria' }, no('unsupported_indicator', 'unemployment rate')],
  ['GDP level not covered', { indicator: 'GDP', country: 'Nigeria', year: '2020' }, no('unsupported_indicator', 'real GDP growth')],
  ['question asks something else', { question: 'What is the population of Kenya in 2020?' }, no('unsupported_indicator', 'inflation')],
  ['unknown country', { indicator: 'unemployment rate', country: 'Atlantis', year: '2020' }, no('unknown_country', 'ISO code')],
  // A capital city in place of the country: the series is national, so the country's figure is given and the answer says so.
  ['capital city as the country', { indicator: 'unemployment rate', country: 'Nairobi', year: '2015' }, ok({ code: 'KEN', year: 2015, check: ['KEN', U, 2015], says: 'Nairobi is the capital of Kenya', limit: 'whole country', conf: 0.85 })],
  ['capital city, older spelling', { indicator: 'inflation', country: 'Ulan Bator', year: '2015' }, ok({ code: 'MNG', year: 2015, series: I, check: ['MNG', I, 2015], says: 'capital of Mongolia' })],
  ['capital city, newer spelling than the list', { indicator: 'unemployment rate', country: 'Kyiv', year: '2019' }, ok({ code: 'UKR', year: 2019, check: ['UKR', U, 2019], says: 'Kyiv is the capital of Ukraine' })],
  ['capital city inside the question', { indicator: 'unemployment rate', question: 'What was the unemployment rate in Nairobi in 2015?' }, ok({ code: 'KEN', year: 2015, check: ['KEN', U, 2015], says: 'Nairobi is the capital of Kenya' })],
  ['capital and its country together is the country', { indicator: 'unemployment rate', country: 'Paris, France', year: '2018' }, ok({ code: 'FRA', year: 2018, notSays: 'capital' })],
  ['a place that is both a country and its capital has no note', { indicator: 'inflation', country: 'Singapore', year: '2018' }, ok({ code: 'SGP', year: 2018, series: I, notSays: 'capital' })],
  ['a capital that is also a plain word is not guessed', { indicator: 'unemployment rate', country: 'Male', year: '2019' }, no('unknown_country', 'ISO code')],
  ['a capital that is also a city elsewhere is not guessed', { indicator: 'unemployment rate', country: 'Victoria', year: '2019' }, no('unknown_country', 'ISO code')],
  ['male in the indicator is never the Maldives', { indicator: 'male unemployment rate', question: 'What was the male unemployment rate in 2015 in Kenya?' }, ok({ code: 'KEN', year: 2015, series: 'SL.UEM.TOTL.MA.ZS', notSays: 'capital' })],
  ['ambiguous Congo', { indicator: 'unemployment rate', country: 'Congo', year: '2020' }, no('unknown_country', 'ISO code')],
  ['missing country', { indicator: 'unemployment rate', year: '2020' }, no('missing_country', 'Name a country')],
  ['nothing at all', {}, no('missing_country', 'Name a country')],
  ['year out of range', { indicator: 'unemployment rate', country: 'Nigeria', year: '1900' }, no('bad_year', '1960 to 2100')],
  ['year not a number', { indicator: 'unemployment rate', country: 'Nigeria', year: 'last year' }, no('bad_year', '1960 to 2100')],
  ['two years in question', { question: 'unemployment in Nigeria between 2015 and 2018' }, no('many_years', 'one year at a time')],
  // ---- wider World Bank series, named in plain words ----
  ['total trade share of GDP', { indicator: 'total trade as a percent of GDP', country: 'Malaysia', year: '2019' }, ok({ code: 'MYS', year: 2019, series: 'NE.TRD.GNFS.ZS', check: ['MYS', 'NE.TRD.GNFS.ZS', 2019], words: 'percent of GDP', labelStart: 'Total trade' })],
  ['trade as a share, latest', { indicator: 'trade as a share of GDP', country: 'Chile' }, ok({ code: 'CHL', latest: true, series: 'NE.TRD.GNFS.ZS', check: ['CHL', 'NE.TRD.GNFS.ZS', null] })],
  ['exports share', { indicator: 'exports of goods and services (% of GDP)', country: 'Poland', year: '2018' }, ok({ code: 'POL', year: 2018, series: 'NE.EXP.GNFS.ZS', check: ['POL', 'NE.EXP.GNFS.ZS', 2018] })],
  ['imports share', { indicator: 'imports as a share of GDP', country: 'Poland', year: '2018' }, ok({ code: 'POL', year: 2018, series: 'NE.IMP.GNFS.ZS', check: ['POL', 'NE.IMP.GNFS.ZS', 2018] })],
  ['GDP per capita growth', { indicator: 'GDP per capita growth', country: 'Kenya', year: '2021' }, ok({ code: 'KEN', year: 2021, series: 'NY.GDP.PCAP.KD.ZG', check: ['KEN', 'NY.GDP.PCAP.KD.ZG', 2021] })],
  ['inflation by GDP deflator', { indicator: 'inflation, GDP deflator', country: 'Ghana', year: '2020' }, ok({ code: 'GHA', year: 2020, series: 'NY.GDP.DEFL.KD.ZG', check: ['GHA', 'NY.GDP.DEFL.KD.ZG', 2020] })],
  ['youth unemployment', { indicator: 'youth unemployment rate', country: 'Brazil', year: '2019' }, ok({ code: 'BRA', year: 2019, series: 'SL.UEM.1524.ZS', check: ['BRA', 'SL.UEM.1524.ZS', 2019] })],
  ['female unemployment', { indicator: 'female unemployment rate', country: 'Spain', year: '2016' }, ok({ code: 'ESP', year: 2016, series: 'SL.UEM.TOTL.FE.ZS', check: ['ESP', 'SL.UEM.TOTL.FE.ZS', 2016] })],
  ['male unemployment', { indicator: 'male unemployment', country: 'Spain', year: '2016' }, ok({ code: 'ESP', year: 2016, series: 'SL.UEM.TOTL.MA.ZS', check: ['ESP', 'SL.UEM.TOTL.MA.ZS', 2016] })],
  ['labour force participation', { indicator: 'labour force participation rate', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, series: 'SL.TLF.CACT.ZS', check: ['PER', 'SL.TLF.CACT.ZS', 2018] })],
  ['female participation', { indicator: 'female labor force participation', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, series: 'SL.TLF.CACT.FE.ZS', check: ['PER', 'SL.TLF.CACT.FE.ZS', 2018] })],
  ['male participation', { indicator: 'labour force participation, male', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, series: 'SL.TLF.CACT.MA.ZS' })],
  ['employment to population', { indicator: 'employment to population ratio', country: 'Italy', year: '2017' }, ok({ code: 'ITA', year: 2017, series: 'SL.EMP.TOTL.SP.ZS', check: ['ITA', 'SL.EMP.TOTL.SP.ZS', 2017] })],
  ['population growth', { indicator: 'population growth rate', country: 'Egypt, Arab Rep.', year: '2015' }, ok({ code: 'EGY', year: 2015, series: 'SP.POP.GROW', check: ['EGY', 'SP.POP.GROW', 2015], words: 'in Egypt' })],
  ['urban population share', { indicator: 'urban population (% of total)', country: 'Japan', year: '2020' }, ok({ code: 'JPN', year: 2020, series: 'SP.URB.TOTL.IN.ZS', check: ['JPN', 'SP.URB.TOTL.IN.ZS', 2020] })],
  ['urban population growth', { indicator: 'urban population growth', country: 'Japan', year: '2020' }, ok({ code: 'JPN', year: 2020, series: 'SP.URB.GROW', check: ['JPN', 'SP.URB.GROW', 2020] })],
  ['current account', { indicator: 'current account balance', country: 'Australia', year: '2012' }, ok({ code: 'AUS', year: 2012, series: 'BN.CAB.XOKA.GD.ZS', check: ['AUS', 'BN.CAB.XOKA.GD.ZS', 2012] })],
  ['FDI inflows', { indicator: 'foreign direct investment, net inflows', country: 'Ireland', year: '2015' }, ok({ code: 'IRL', year: 2015, series: 'BX.KLT.DINV.WD.GD.ZS', check: ['IRL', 'BX.KLT.DINV.WD.GD.ZS', 2015] })],
  ['gross capital formation', { indicator: 'gross capital formation', country: 'India', year: '2019' }, ok({ code: 'IND', year: 2019, series: 'NE.GDI.TOTL.ZS', check: ['IND', 'NE.GDI.TOTL.ZS', 2019] })],
  ['gross savings', { indicator: 'gross savings', country: 'India', year: '2019' }, ok({ code: 'IND', year: 2019, series: 'NY.GNS.ICTR.ZS', check: ['IND', 'NY.GNS.ICTR.ZS', 2019] })],
  ['government consumption', { indicator: 'government final consumption', country: 'France', year: '2019' }, ok({ code: 'FRA', year: 2019, series: 'NE.CON.GOVT.ZS', check: ['FRA', 'NE.CON.GOVT.ZS', 2019] })],
  ['household consumption', { indicator: 'household consumption', country: 'France', year: '2019' }, ok({ code: 'FRA', year: 2019, series: 'NE.CON.PRVT.ZS' })],
  ['tax revenue', { indicator: 'tax revenue (% of GDP)', country: 'Kenya', year: '2018' }, ok({ code: 'KEN', year: 2018, series: 'GC.TAX.TOTL.GD.ZS', check: ['KEN', 'GC.TAX.TOTL.GD.ZS', 2018] })],
  ['government expense', { indicator: 'general government expense', country: 'Canada', year: '2018' }, ok({ code: 'CAN', year: 2018, series: 'GC.XPN.TOTL.GD.ZS' })],
  ['military spending', { indicator: 'military spending', country: 'Israel', year: '2019' }, ok({ code: 'ISR', year: 2019, series: 'MS.MIL.XPND.GD.ZS', check: ['ISR', 'MS.MIL.XPND.GD.ZS', 2019] })],
  ['health spending', { indicator: 'health expenditure', country: 'Sweden', year: '2019' }, ok({ code: 'SWE', year: 2019, series: 'SH.XPD.CHEX.GD.ZS', check: ['SWE', 'SH.XPD.CHEX.GD.ZS', 2019] })],
  ['education spending', { indicator: 'education spending', country: 'Sweden', year: '2019' }, ok({ code: 'SWE', year: 2019, series: 'SE.XPD.TOTL.GD.ZS' })],
  ['research spending', { indicator: 'research and development expenditure', country: 'Finland', year: '2019' }, ok({ code: 'FIN', year: 2019, series: 'GB.XPD.RSDV.GD.ZS', check: ['FIN', 'GB.XPD.RSDV.GD.ZS', 2019] })],
  ['agriculture value added', { indicator: 'agriculture value added', country: 'Vietnam', year: '2019' }, ok({ code: 'VNM', year: 2019, series: 'NV.AGR.TOTL.ZS', check: ['VNM', 'NV.AGR.TOTL.ZS', 2019] })],
  ['industry value added', { indicator: 'industry value added (% of GDP)', country: 'Vietnam', year: '2019' }, ok({ code: 'VNM', year: 2019, series: 'NV.IND.TOTL.ZS' })],
  ['manufacturing value added', { indicator: 'manufacturing, value added', country: 'Vietnam', year: '2019' }, ok({ code: 'VNM', year: 2019, series: 'NV.IND.MANF.ZS' })],
  ['services value added', { indicator: 'services sector share of GDP', country: 'Vietnam', year: '2019' }, ok({ code: 'VNM', year: 2019, series: 'NV.SRV.TOTL.ZS', check: ['VNM', 'NV.SRV.TOTL.ZS', 2019] })],
  ['lending interest rate', { indicator: 'lending interest rate', country: 'Colombia', year: '2019' }, ok({ code: 'COL', year: 2019, series: 'FR.INR.LEND', check: ['COL', 'FR.INR.LEND', 2019] })],
  ['deposit interest rate', { indicator: 'deposit interest rate', country: 'Colombia', year: '2019' }, ok({ code: 'COL', year: 2019, series: 'FR.INR.DPST' })],
  ['real interest rate', { indicator: 'real interest rate', country: 'Colombia', year: '2019' }, ok({ code: 'COL', year: 2019, series: 'FR.INR.RINR' })],
  ['non performing loans', { indicator: 'bank non-performing loans', country: 'Colombia', year: '2019' }, ok({ code: 'COL', year: 2019, series: 'FB.AST.NPER.ZS', check: ['COL', 'FB.AST.NPER.ZS', 2019] })],
  ['credit to private sector', { indicator: 'domestic credit to the private sector', country: 'Chile', year: '2019' }, ok({ code: 'CHL', year: 2019, series: 'FS.AST.PRVT.GD.ZS', check: ['CHL', 'FS.AST.PRVT.GD.ZS', 2019] })],
  ['broad money share', { indicator: 'broad money (% of GDP)', country: 'Morocco', year: '2019' }, ok({ code: 'MAR', year: 2019, series: 'FM.LBL.BMNY.GD.ZS', check: ['MAR', 'FM.LBL.BMNY.GD.ZS', 2019] })],
  ['broad money growth', { indicator: 'broad money growth', country: 'Morocco', year: '2019' }, ok({ code: 'MAR', year: 2019, series: 'FM.LBL.BMNY.ZG' })],
  ['poverty, international line', { indicator: 'poverty headcount at the international line', country: 'Peru', year: '2019' }, ok({ code: 'PER', year: 2019, series: 'SI.POV.DDAY', check: ['PER', 'SI.POV.DDAY', 2019] })],
  ['poverty, national lines', { indicator: 'poverty headcount ratio at national poverty lines', country: 'Peru', year: '2019' }, ok({ code: 'PER', year: 2019, series: 'SI.POV.NAHC', check: ['PER', 'SI.POV.NAHC', 2019] })],
  ['Gini index', { indicator: 'Gini index', country: 'Brazil', year: '2019' }, ok({ code: 'BRA', year: 2019, series: 'SI.POV.GINI', check: ['BRA', 'SI.POV.GINI', 2019], words: 'not a percent' })],
  ['literacy', { indicator: 'adult literacy rate', country: 'Egypt', year: '2017' }, ok({ code: 'EGY', year: 2017, series: 'SE.ADT.LITR.ZS', check: ['EGY', 'SE.ADT.LITR.ZS', 2017] })],
  ['primary enrolment', { indicator: 'school enrollment, primary (% gross)', country: 'Ghana', year: '2019' }, ok({ code: 'GHA', year: 2019, series: 'SE.PRM.ENRR', check: ['GHA', 'SE.PRM.ENRR', 2019] })],
  ['secondary enrolment', { indicator: 'secondary school enrolment', country: 'Ghana', year: '2019' }, ok({ code: 'GHA', year: 2019, series: 'SE.SEC.ENRR' })],
  ['tertiary enrolment', { indicator: 'tertiary enrollment', country: 'Ghana', year: '2019' }, ok({ code: 'GHA', year: 2019, series: 'SE.TER.ENRR' })],
  ['electricity access', { indicator: 'access to electricity', country: 'Nigeria', year: '2019' }, ok({ code: 'NGA', year: 2019, series: 'EG.ELC.ACCS.ZS', check: ['NGA', 'EG.ELC.ACCS.ZS', 2019] })],
  ['internet users', { indicator: 'internet users', country: 'Nigeria', year: '2019' }, ok({ code: 'NGA', year: 2019, series: 'IT.NET.USER.ZS', check: ['NGA', 'IT.NET.USER.ZS', 2019] })],
  ['mobile subscriptions', { indicator: 'mobile subscriptions per 100 people', country: 'Nigeria', year: '2019' }, ok({ code: 'NGA', year: 2019, series: 'IT.CEL.SETS.P2', check: ['NGA', 'IT.CEL.SETS.P2', 2019], words: 'per 100 people' })],
  ['renewable energy share', { indicator: 'renewable energy share', country: 'Norway', year: '2019' }, ok({ code: 'NOR', year: 2019, series: 'EG.FEC.RNEW.ZS', check: ['NOR', 'EG.FEC.RNEW.ZS', 2019] })],
  ['forest area', { indicator: 'forest area', country: 'Brazil', year: '2020' }, ok({ code: 'BRA', year: 2020, series: 'AG.LND.FRST.ZS', check: ['BRA', 'AG.LND.FRST.ZS', 2020] })],
  ['arable land', { indicator: 'arable land', country: 'Ukraine', year: '2019' }, ok({ code: 'UKR', year: 2019, series: 'AG.LND.ARBL.ZS' })],
  ['older people share', { indicator: 'population aged 65 and above', country: 'Japan', year: '2019' }, ok({ code: 'JPN', year: 2019, series: 'SP.POP.65UP.TO.ZS' })],
  // ---- World Bank codes typed in the request ----
  ['typed code, carried', { indicator: 'NE.TRD.GNFS.ZS', country: 'Denmark', year: '2018' }, ok({ code: 'DNK', year: 2018, series: 'NE.TRD.GNFS.ZS', check: ['DNK', 'NE.TRD.GNFS.ZS', 2018] })],
  ['typed code, lower case in brackets', { indicator: 'Trade (% of GDP) [ne.exp.gnfs.zs]', country: 'Denmark', year: '2018' }, ok({ code: 'DNK', year: 2018, series: 'NE.EXP.GNFS.ZS', check: ['DNK', 'NE.EXP.GNFS.ZS', 2018] })],
  ['typed code, not in our table', { indicator: 'SL.EMP.SELF.ZS', country: 'Denmark', year: '2018' }, ok({ code: 'DNK', year: 2018, series: 'SL.EMP.SELF.ZS', check: ['DNK', 'SL.EMP.SELF.ZS', 2018], words: 'percent' })],
  ['typed code, not a percent', { indicator: 'SP.POP.TOTL', country: 'Denmark', year: '2018' }, no('unsupported_indicator', 'percent')],
  ['typed code that does not exist', { indicator: 'XX.NOPE.ZZ', country: 'Denmark', year: '2018' }, no('unsupported_indicator', 'not found')],
  // ---- country shapes ----
  ['code in brackets', { indicator: 'GDP growth (annual %)', country: 'Iran, Islamic Rep. (IRN)', year: '2019' }, ok({ code: 'IRN', year: 2019, series: G, check: ['IRN', G, 2019] })],
  ['Bank style name Egypt', { indicator: 'unemployment rate', country: 'Egypt, Arab Rep.', year: '2019' }, ok({ code: 'EGY', year: 2019, check: ['EGY', U, 2019] })],
  ['Bank style name Iran', { indicator: 'unemployment rate', country: 'Iran, Islamic Rep.', year: '2019' }, ok({ code: 'IRN', year: 2019 })],
  ['Bank style name Korea', { indicator: 'unemployment rate', country: 'Korea, Rep.', year: '2019' }, ok({ code: 'KOR', year: 2019 })],
  ['Russian Federation', { indicator: 'unemployment rate', country: 'Russian Federation', year: '2019' }, ok({ code: 'RUS', year: 2019 })],
  ['Hong Kong SAR', { indicator: 'unemployment rate', country: 'Hong Kong SAR, China', year: '2019' }, ok({ code: 'HKG', year: 2019 })],
  ['Turkiye', { indicator: 'unemployment rate', country: 'Türkiye', year: '2019' }, ok({ code: 'TUR', year: 2019 })],
  ['ISO2 DE', { indicator: 'unemployment rate', country: 'DE', year: '2019' }, ok({ code: 'DEU', year: 2019 })],
  ['euro area wording', { indicator: 'unemployment rate', country: 'Euro Area', year: '2019' }, ok({ code: 'EMU', year: 2019, check: ['EMU', U, 2019], words: 'in the euro area', notWords: 'in Euro area' })],
  ['European Union wording', { indicator: 'unemployment rate', country: 'European Union', year: '2019' }, ok({ code: 'EUU', year: 2019, words: 'in the European Union' })],
  ['OECD members', { indicator: 'unemployment rate', country: 'OECD members', year: '2019' }, ok({ code: 'OED', year: 2019, words: 'the OECD member countries' })],
  ['Sub Saharan Africa wording', { indicator: 'unemployment rate', country: 'Sub Saharan Africa', year: '2019' }, ok({ code: 'SSF', year: 2019 })],
  ['the Bahamas', { indicator: 'unemployment rate', country: 'Bahamas, The', year: '2019' }, ok({ code: 'BHS', year: 2019, words: 'in the Bahamas' })],
  ['the Netherlands', { indicator: 'unemployment rate', country: 'Netherlands', year: '2019' }, ok({ code: 'NLD', year: 2019, words: 'in the Netherlands' })],
  ['the Philippines', { indicator: 'unemployment rate', country: 'Philippines', year: '2019' }, ok({ code: 'PHL', year: 2019, words: 'in the Philippines' })],
  ['world wording', { indicator: 'unemployment rate', country: 'World', year: '2019' }, ok({ code: 'WLD', year: 2019, words: 'in the world' })],
  ['code in brackets with a group', { indicator: 'unemployment rate', country: 'Euro area (EMU)', year: '2019' }, ok({ code: 'EMU', year: 2019 })],
  // ---- years ----
  ['year not published yet, a group', { indicator: 'unemployment rate', country: 'Euro Area', year: '2090' }, ok({ code: 'EMU', beyond: 2090, check: ['EMU', U, null] })],
  ['year not published, trade', { indicator: 'trade (% of GDP)', country: 'Poland', year: '2099' }, ok({ code: 'POL', beyond: 2099, series: 'NE.TRD.GNFS.ZS' })],
  ['year before the record', { indicator: 'youth unemployment rate', country: 'Germany', year: '1975' }, no('no_value_year', 'runs from 1991')],
  ['year word latest', { indicator: 'unemployment rate', country: 'Nigeria', year: 'latest' }, ok({ code: 'NGA', latest: true })],
  // ---- unclear and not covered ----
  ['unclear, about jobs', { indicator: 'jobs situation', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, maxConf: 0.8 })],
  // ---- loose everyday wording ----
  ['loose: spend', { indicator: 'education spend', country: 'Ghana', year: '2018' }, ok({ code: 'GHA', year: 2018, series: 'SE.XPD.TOTL.GD.ZS', check: ['GHA', 'SE.XPD.TOTL.GD.ZS', 2018] })],
  ['loose: outlays, share of the economy', { indicator: 'health outlays as a share of the economy', country: 'Japan', year: '2019' }, ok({ code: 'JPN', year: 2019, series: 'SH.XPD.CHEX.GD.ZS', check: ['JPN', 'SH.XPD.CHEX.GD.ZS', 2019], words: 'percent of GDP' })],
  ['loose: research spend ratio', { indicator: 'research spend ratio', country: 'Korea, Rep.', year: '2019' }, ok({ code: 'KOR', year: 2019, series: 'GB.XPD.RSDV.GD.ZS', check: ['KOR', 'GB.XPD.RSDV.GD.ZS', 2019] })],
  ['loose: defence burden', { indicator: 'defence burden', country: 'Poland', year: '2020' }, ok({ code: 'POL', year: 2020, series: 'MS.MIL.XPND.GD.ZS', check: ['POL', 'MS.MIL.XPND.GD.ZS', 2020] })],
  ['loose: access to power', { indicator: 'access to power', country: 'Kenya', year: '2019' }, ok({ code: 'KEN', year: 2019, series: 'EG.ELC.ACCS.ZS', check: ['KEN', 'EG.ELC.ACCS.ZS', 2019] })],
  ['loose: investment ratio', { indicator: 'investment ratio', country: 'India', year: '2018' }, ok({ code: 'IND', year: 2018, series: 'NE.GDI.TOTL.ZS', check: ['IND', 'NE.GDI.TOTL.ZS', 2018] })],
  ['loose: foreign investment', { indicator: 'foreign investment share', country: 'Vietnam', year: '2018' }, ok({ code: 'VNM', year: 2018, series: 'BX.KLT.DINV.WD.GD.ZS' })],
  ['loose: growth per head', { indicator: 'growth per head', country: 'Chile', year: '2017' }, ok({ code: 'CHL', year: 2017, series: 'NY.GDP.PCAP.KD.ZG', check: ['CHL', 'NY.GDP.PCAP.KD.ZG', 2017] })],
  ['loose: services share of the economy', { indicator: 'services share of the economy', country: 'France', year: '2019' }, ok({ code: 'FRA', year: 2019, series: 'NV.SRV.TOTL.ZS' })],
  ['loose: farm jobs', { indicator: 'farm jobs share', country: 'India', year: '2019' }, ok({ code: 'IND', year: 2019, series: 'SL.AGR.EMPL.ZS', check: ['IND', 'SL.AGR.EMPL.ZS', 2019] })],
  ['loose: factory share', { indicator: 'factory share of GDP', country: 'Vietnam', year: '2019' }, ok({ code: 'VNM', year: 2019, series: 'NV.IND.MANF.ZS' })],
  ['loose: old age share', { indicator: 'old age share', country: 'Italy', year: '2020' }, ok({ code: 'ITA', year: 2020, series: 'SP.POP.65UP.TO.ZS', check: ['ITA', 'SP.POP.65UP.TO.ZS', 2020] })],
  ['loose: working age share', { indicator: 'working age share', country: 'Japan', year: '2018' }, ok({ code: 'JPN', year: 2018, series: 'SP.POP.1564.TO.ZS' })],
  ['loose: women in work', { indicator: 'women in work', country: 'Sweden', year: '2019' }, ok({ code: 'SWE', year: 2019, series: 'SL.EMP.TOTL.SP.FE.ZS' })],
  ['loose: research intensity', { indicator: 'research intensity', country: 'Israel', year: '2019' }, ok({ code: 'ISR', year: 2019, series: 'GB.XPD.RSDV.GD.ZS' })],
  ['a plural name says were', { indicator: 'exports', country: 'Chile', year: '2018' }, ok({ code: 'CHL', year: 2018, series: 'NE.EXP.GNFS.ZS', words: 'in 2018 were' })],
  ['a singular name says was', { indicator: 'services value added', country: 'Chile', year: '2018' }, ok({ code: 'CHL', year: 2018, series: 'NV.SRV.TOTL.ZS', words: 'in 2018 was' })],
  ['a record that ended long ago says so', { indicator: 'government debt', country: 'Norway', year: '2021' }, ok({ code: 'NOR', series: D, maxConf: 0.3, words: 'record for central government debt in Norway ends in', limit: 'old figure' })],
  ['loose: output growth', { indicator: 'output growth', country: 'Kenya', year: '2019' }, ok({ code: 'KEN', year: 2019, series: G, check: ['KEN', G, 2019] })],
  ['loose: govt spend ratio', { indicator: 'govt spend ratio', country: 'Brazil', year: '2019' }, ok({ code: 'BRA', year: 2019, series: 'GC.XPN.TOTL.GD.ZS' })],
  ['loose: consumption ratio', { indicator: 'consumption ratio', country: 'Mexico', year: '2019' }, ok({ code: 'MEX', year: 2019, series: 'NE.CON.PRVT.ZS', check: ['MEX', 'NE.CON.PRVT.ZS', 2019] })],
  ['loose: services ratio is the share of GDP', { indicator: 'services ratio', country: 'India', year: '2019' }, ok({ code: 'IND', year: 2019, series: 'NV.SRV.TOTL.ZS' })],
  ['loose: agri share', { indicator: 'agri share', country: 'Kenya', year: '2019' }, ok({ code: 'KEN', year: 2019, series: 'NV.AGR.TOTL.ZS' })],
  ['loose: credit ratio', { indicator: 'credit ratio', country: 'Chile', year: '2019' }, ok({ code: 'CHL', year: 2019, series: 'FS.AST.PRVT.GD.ZS' })],
  ['pay is not read as unemployment', { indicator: 'wage growth', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'not covered')],
  ['listed: one word must be the whole name', { indicator: 'fertilizer', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'not covered')],
  ['school enrolment with no level says so', { indicator: 'school enrolment rate', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, series: 'SE.PRM.ENRR', maxConf: 0.8, words: 'Primary school', limit: 'No school level was named' })],
  ['enrolment in higher education', { indicator: 'enrolment in higher education', country: 'Peru', year: '2017' }, ok({ code: 'PER', year: 2017, series: 'SE.TER.ENRR' })],
  ['a typed code still gets the plain row', { indicator: 'SE.PRM.ENRR', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, series: 'SE.PRM.ENRR', notLimit: 'No school level was named' })],
  // ---- series outside our table, found by their words in the World Bank's own list ----
  ['listed: oil rents', { indicator: 'oil rents', country: 'Nigeria', year: '2019' }, ok({ code: 'NGA', year: 2019, series: 'NY.GDP.PETR.RT.ZS', check: ['NGA', 'NY.GDP.PETR.RT.ZS', 2019], maxConf: 0.8, words: 'Oil rents for Nigeria in 2019 were', limit: 'matched to this World Bank series' })],
  ['listed: natural resource rents', { indicator: 'natural resource rents', country: 'Chile', year: '2019' }, ok({ code: 'CHL', year: 2019, series: 'NY.GDP.TOTL.RT.ZS', check: ['CHL', 'NY.GDP.TOTL.RT.ZS', 2019], maxConf: 0.8 })],
  ['listed: part time employment', { indicator: 'part time employment share', country: 'Germany', year: '2019' }, ok({ code: 'DEU', year: 2019, series: 'SL.TLF.PART.ZS', check: ['DEU', 'SL.TLF.PART.ZS', 2019], words: 'Part time employment for Germany', notWords: ', total' })],
  ['listed: a narrower series beats a general row', { indicator: 'fuel exports', country: 'Nigeria', year: '2019' }, ok({ code: 'NGA', year: 2019, series: 'TX.VAL.FUEL.ZS.UN', check: ['NGA', 'TX.VAL.FUEL.ZS.UN', 2019], words: 'percent of merchandise exports' })],
  ['listed: debt service is not services', { indicator: 'debt service', country: 'Ghana', year: '2019' }, ok({ code: 'GHA', year: 2019, series: 'DT.TDS.DECT.GN.ZS', check: ['GHA', 'DT.TDS.DECT.GN.ZS', 2019] })],
  ['listed: merchandise trade', { indicator: 'merchandise trade', country: 'Mexico', year: '2019' }, ok({ code: 'MEX', year: 2019, series: 'TG.VAL.TOTL.GD.ZS', check: ['MEX', 'TG.VAL.TOTL.GD.ZS', 2019] })],
  ['listed: modelled ILO series is the one taken', { indicator: 'self employed share', country: 'Italy', year: '2019' }, ok({ code: 'ITA', year: 2019, series: 'SL.EMP.SELF.ZS', words: 'modelled ILO estimate' })],
  ['listed: from the question alone', { question: 'What were oil rents in Angola in 2018?' }, ok({ code: 'AGO', year: 2018, series: 'NY.GDP.PETR.RT.ZS', check: ['AGO', 'NY.GDP.PETR.RT.ZS', 2018] })],
  ['listed: a level is never read as its growth', { indicator: 'GDP per capita', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'real GDP growth')],
  ['listed: one loose word is not enough', { indicator: 'tourism', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'not covered')],
  ['listed: no figure for that place', { indicator: 'debt service', country: 'Norway', year: '2019' }, no('no_value', 'publishes no figure')],
  ['an unused word is said', { indicator: 'core inflation', country: 'Brazil', year: '2019' }, ok({ code: 'BRA', year: 2019, series: I, maxConf: 0.85, limit: 'Not every word' })],
  ['a fully matched text has no such note', { indicator: 'consumer price inflation', country: 'Brazil', year: '2019' }, ok({ code: 'BRA', year: 2019, series: I, notLimit: 'Not every word' })],
  ['unclear, about work', { indicator: 'labour market', country: 'Peru', year: '2018' }, ok({ code: 'PER', year: 2018, maxConf: 0.8 })],
  ['not a percent, life expectancy', { indicator: 'life expectancy', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'unemployment rate')],
  ['not a percent, GDP per capita', { indicator: 'GDP per capita (current US$)', country: 'Peru', year: '2018' }, no('unsupported_indicator', 'real GDP growth')],
  ['question only, trade', { question: 'What was total trade as a share of GDP in Portugal in 2017?' }, ok({ code: 'PRT', year: 2017, series: 'NE.TRD.GNFS.ZS', check: ['PRT', 'NE.TRD.GNFS.ZS', 2017] })],
  ['question names the variant', { indicator: 'unemployment rate', country: 'Portugal', year: '2017', question: 'What was the youth unemployment rate in Portugal in 2017?' }, ok({ code: 'PRT', year: 2017, series: 'SL.UEM.1524.ZS' })],
  ['question with name and ticker style country', { indicator: 'inflation', country: 'Thailand (THA)', year: '2019' }, ok({ code: 'THA', year: 2019, series: I })],
  // ---- central bank and market rates ----
  ['bank rate, a year', { indicator: 'Bank of England Bank Rate', country: 'United Kingdom', year: '2023' }, ok({ code: 'GBR', year: 2023, rate: 5.25, asOf: '2023-12', series: 'IUDBEDR', rateEngine: true, words: 'last figure published in 2023' })],
  ['policy rate, UK, year', { indicator: 'policy interest rate', country: 'United Kingdom', year: '2021' }, ok({ code: 'GBR', year: 2021, rate: 0.25, asOf: '2021-12', series: 'IUDBEDR', rateEngine: true })],
  ['overnight target, Canada', { indicator: 'Bank of Canada target for the overnight rate', country: 'Canada', year: '2022' }, ok({ code: 'CAN', year: 2022, rate: 4.25, asOf: '2022-12', series: 'V39079', rateEngine: true })],
  ['deposit facility, euro area, past year', { indicator: 'ECB deposit facility rate', country: 'Euro area', year: '2022' }, ok({ code: 'EMU', year: 2022, rate: 2, asOf: '2022-12', rateEngine: true, series: 'FM/D.U2.EUR.4F.KR.DFR.LEV' })],
  ['refinancing rate, a member state, year', { indicator: 'ECB main refinancing operations rate', country: 'Germany', year: '2021' }, ok({ code: 'DEU', year: 2021, rate: 0, asOf: '2021-12', rateEngine: true, series: 'FM/D.U2.EUR.4F.KR.MRR_FR.LEV' })],
  ['deposit facility rate, this year', { indicator: 'ECB deposit facility rate', country: 'euro area', year: String(new Date().getFullYear()) }, ok({ code: 'EMU', rateEngine: true, series: 'FM/D.U2.EUR.4F.KR.DFR.LEV', words: 'so far in' })],
  ['rate, no year', { indicator: 'Bank of England Bank Rate', country: 'UK' }, ok({ code: 'GBR', latest: true, series: 'IUDBEDR', rateEngine: true })],
  ['plain interest rate, covered place', { indicator: 'interest rate', country: 'United Kingdom', year: '2021' }, ok({ code: 'GBR', year: 2021, rate: 0.25, rateEngine: true, series: 'IUDBEDR' })],
  ['plain interest rate, a central bank in the BIS record', { indicator: 'interest rate', country: 'Colombia', year: '2019' }, ok({ code: 'COL', year: 2019, rateEngine: true, rate: 4.25, words: 'policy rate' })],
  ['plain interest rate, no published policy rate held', { indicator: 'interest rate', country: 'Kenya', year: '2019' }, ok({ code: 'KEN', year: 2019, rateEngine: true, maxConf: 0.8, words: 'lending' })],
  ['central bank rate not carried', { indicator: 'central bank policy rate', country: 'Nigeria', year: '2020' }, no('country_not_covered', 'We do not carry')],
];

const bad = [];
let pass = 0;
const wordsOf = (s) => s.trim().split(/\s+/).length;
function checkText(s) {
  const e = [];
  const bare = s.replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');
  if (/[\u2010-\u2015]/.test(bare) || /\w-\w/.test(bare) || / - /.test(bare)) e.push('dash');
  if (wordsOf(s) > 60) e.push('over 60 words');
  return e;
}
{
  const w0 = Date.now();
  await warm();
  await warmFinished();
  console.log(`warm up took ${((Date.now() - w0) / 1000).toFixed(1)}s; memory ${JSON.stringify(memoryReport())}`);
}
for (const [label, q, exp] of CASES) {
  const t0 = Date.now();
  const r = await macroIndicator(q);
  const secs = ((Date.now() - t0) / 1000).toFixed(2);
  const errs = [];
  const b = r.body;
  if (exp.ok) {
    if (r.status !== 200) errs.push(`status ${r.status}: ${b.error}`);
    else {
      if (Object.keys(b)[0] !== 'answer') errs.push('answer not first');
      if (typeof b.rate_pct !== 'number') errs.push('rate_pct not a number');
      if (b.country_code !== exp.code) errs.push(`country ${b.country_code}`);
      if (exp.year && b.year !== exp.year) errs.push(`year ${b.year}`);
      if (exp.latest != null && b.latest !== exp.latest) errs.push(`latest ${b.latest}`);
      if (!exp.rateEngine && b.series_code !== (exp.series || U)) errs.push(`series ${b.series_code}`);
      if (exp.words && !b.answer.includes(exp.words)) errs.push(`answer lacks "${exp.words}": ${b.answer}`);
      if (exp.notWords && b.answer.includes(exp.notWords)) errs.push(`answer has "${exp.notWords}"`);
      if (exp.maxConf != null && !(b.confidence <= exp.maxConf)) errs.push(`confidence ${b.confidence}`);
      if (exp.limit && !(b.limitations || []).some((l) => l.includes(exp.limit))) errs.push(`no limitation with "${exp.limit}"`);
      if (exp.notLimit && (b.limitations || []).some((l) => l.includes(exp.notLimit))) errs.push(`limitation has "${exp.notLimit}"`);
      if (exp.beyond && (b.year_asked !== exp.beyond || !/has no figure for \d{4} yet|no \d{4} figure yet/.test(b.answer) || !/The latest, for \d{4}/.test(b.answer) || b.latest !== false)) errs.push('beyond not worded');
      if (exp.beyond && !(b.confidence < 0.7)) errs.push('beyond confidence');
      if (exp.asOf && !b.as_of.startsWith(exp.asOf)) errs.push(`as_of ${b.as_of}`);
      if (exp.rate != null && b.rate_pct !== exp.rate) errs.push(`rate ${b.rate_pct} not ${exp.rate}`);
      if (b.answer.split(/\s+/).length > 45) errs.push('answer over 45 words');
      if (exp.says && !b.answer.includes(exp.says)) errs.push(`answer lacks "${exp.says}"`);
      if (exp.notSays && b.answer.includes(exp.notSays)) errs.push(`answer has "${exp.notSays}"`);
      if (exp.limit && !(b.limitations || []).some((l) => l.includes(exp.limit))) errs.push(`no limitation with "${exp.limit}"`);
      if (exp.conf != null && b.confidence !== exp.conf) errs.push(`confidence ${b.confidence} not ${exp.conf}`);
      if (!/^[A-Z]/.test(b.answer) || !b.answer.includes(String(b.year))) errs.push('answer does not lead with the fact');
      if (!exp.rateEngine && !b.answer.includes(b.series_code)) errs.push('series missing from the sentence');
      if (exp.labelStart && !b.answer.startsWith(exp.labelStart)) errs.push('label');
      if (b.verdict !== b.answer) errs.push('verdict');
      if (!(b.confidence > 0 && b.confidence <= 1)) errs.push('confidence');
      for (const k of ['as_of', 'source_name', 'source_url', 'fetched_at', ...(exp.rateEngine ? [] : ['last_updated'])]) if (!b[k]) errs.push(`missing ${k}`);
      if (!Array.isArray(b.limitations)) errs.push('limitations');
      errs.push(...checkText(b.answer));
      if (exp.negative && !(b.rate_pct < 0 && b.answer.includes('minus'))) errs.push('negative not worded');
      const dd = Math.abs(b.rate_pct) !== 0 && Math.abs(b.rate_pct) < 0.1 ? 3 : 2;
      const two = (Math.round(Math.abs(b.rate_pct) * 10 ** dd + 1e-7) / 10 ** dd).toFixed(dd);
      if (!b.answer.includes(two)) errs.push(`two decimals ${two} not in sentence`);
      if (exp.check) {
        const rr = await raw(...exp.check);
        if (!rr) errs.push('raw record not readable');
        else if (rr.value !== b.rate_pct || rr.year !== b.year) errs.push(`raw ${rr.value} (${rr.year}) vs ${b.rate_pct} (${b.year})`);
        else console.log(`    hand check: ${label}: ours ${b.rate_pct} (${b.year}), World Bank ${rr.value} (${rr.year}) ${WB(...[exp.check[0], exp.check[1], exp.check[2]])}`);
      }
    }
  } else {
    if (r.status < 400) errs.push(`answered: ${b.answer}`);
    else {
      if (b.reason !== exp.reason) errs.push(`reason ${b.reason}`);
      if (Object.keys(b).join() !== 'error,reason') errs.push('error body shape');
      if (exp.has && !b.error.includes(exp.has)) errs.push(`error lacks "${exp.has}": ${b.error}`);
      if (/\d{3}\b.*(status|http)|undefined|stack|ECONN/i.test(b.error)) errs.push('raw error text');
      if (b.error.split(/[.!?]\s/).length > 3) errs.push('error too long');
      errs.push(...checkText(b.error));
      if (b.error.length && q.country && b.error.toLowerCase().includes(String(q.country).toLowerCase()) && exp.reason === 'unknown_country') errs.push('echoes request');
    }
  }
  if (errs.length) bad.push(label);
  else pass++;
  console.log(`${errs.length ? 'FAIL' : 'ok  '} | ${label.padEnd(34)} | ${r.status} | ${secs}s | ${r.status === 200 ? `${b.rate_pct} ${b.year}` : b.reason}${errs.length ? ' | ' + errs.join('; ') : ''}`);
}

// A repeat read is served from the one day cache, and the contract's field is a JSON number.
{
  const t0 = Date.now();
  const r = await macroIndicator({ indicator: 'unemployment rate', country: 'Nigeria', year: '2023' });
  const fast = Date.now() - t0 < 300 && r.body.rate_pct === 3.074;
  console.log(`${fast ? 'ok  ' : 'FAIL'} | repeat read from cache and exact value 3.074 | ${Date.now() - t0} ms`);
  if (fast) pass++; else bad.push('cache');
}

// Resilience: with the World Bank unreachable, a series we hold answers at once (from memory, then from the disk copy),
// and a series we do not hold is refused in one plain sentence after a short wait, never a raw error.
{
  const realFetch = globalThis.fetch;
  const check = (label, okk, extra = '') => { console.log(`${okk ? 'ok  ' : 'FAIL'} | ${label} ${extra}`); if (okk) pass++; else bad.push(label); };
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    let t0 = Date.now();
    let r = await macroIndicator({ indicator: 'unemployment rate', country: 'Peru', year: '2018' });
    check('network down, held series answers from memory', r.status === 200 && Date.now() - t0 < 300 && r.body.rate_pct === 3.492, `${Date.now() - t0} ms`);
    dropMemory();
    t0 = Date.now();
    r = await macroIndicator({ indicator: 'unemployment rate', country: 'Peru', year: '2018' });
    check('network down, held series answers from the disk copy', r.status === 200 && Date.now() - t0 < 1500 && r.body.rate_pct === 3.492, `${Date.now() - t0} ms`);
    try { unlinkSync(join(CACHE_DIR, 'macro-SE.PRM.UNER.ZS.json')); } catch { /* none yet */ }
    t0 = Date.now();
    r = await macroIndicator({ indicator: 'children out of school', country: 'Peru', year: '2018' });
    const secs = (Date.now() - t0) / 1000;
    check('network down, series never held, plain refusal in time', r.status === 503 && !!r.body.error && Object.keys(r.body).join() === 'error,reason' && secs < 12, `${secs.toFixed(1)}s ${r.body.error}`);
  } finally { globalThis.fetch = realFetch; }
  const t1 = Date.now();
  const r2 = await macroIndicator({ indicator: 'children out of school', country: 'Peru', year: '2018' });
  check('network back, the same series answers', r2.status === 200 || r2.status === 404, `${Date.now() - t1} ms ${r2.status}`);
  const times = [];
  for (const c of ['Kenya', 'Brazil', 'Japan', 'Spain', 'Chile']) { const a = Date.now(); await macroIndicator({ indicator: 'inflation', country: c, year: '2019' }); times.push(Date.now() - a); }
  check('warm answers are quick', Math.max(...times) < 150, `max ${Math.max(...times)} ms`);
}
const total = CASES.length + 1 + 5;
console.log(bad.length ? `failed: ${bad.join(', ')}` : '');
console.log(`${pass} of ${total} behaved as expected`);
process.exit(pass === total ? 0 : 1);
