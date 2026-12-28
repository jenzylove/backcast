// The table of published rates this engine carries. All values are annual percent, as the publisher prints them.
// Each row: id (stable), name (the publisher's own name, written without dashes), say (how the sentence names it),
// geo (us, ea, uk, ca, se, br), src and key (which source and series), freq, dp (decimals the publisher prints; absent
// means print the raw string as published), kind ('set' for an administered rate, 'obs' for a measured one),
// all (every pattern must match the normalised text), none (no pattern may match), any (extra patterns that add weight),
// needGeo (the bare words are shared by more than one country, so the country or issuer must be named),
// dflt (a sentence for limitations when a default was chosen for an unclear request).
// Patterns run on text from normalise() in resolve.mjs: lower case, no punctuation, "30 year", "90 day", "6 month".

const SOFR = /\bsofr\b|secured overnight financing/;
const TSY = /\btreasury\b|\btreasuries\b|\bt bill|\bt note|\bt bond|\bust\b|\bgovernment bond|\bgovt bond|\bus government/;
const AVG_TSY = /\baverage (interest )?rates?\b|\bavg (interest )?rates?\b|\baverage interest\b/;
const AVG_ANY = /\baverage\b|\bavg\b|\bmean\b/;
const OTHER_TENOR = (keep) => new RegExp(`\\b(?!(?:${keep.join('|')})\\b)\\d+ (year|month|day|week)\\b`);

const NYFED_PAGE = (p) => `https://www.newyorkfed.org/markets/reference-rates/${p}`;
const FRED_PAGE = (k) => `https://fred.stlouisfed.org/series/${k}`;

const P = {
  nyfed: { publisher: 'Federal Reserve Bank of New York', short: 'the New York Fed', srcName: 'New York Fed Markets API' },
  h15: { publisher: 'Board of Governors of the Federal Reserve System (H.15)', short: 'the Federal Reserve (H.15)', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  fomc: { publisher: 'Board of Governors of the Federal Reserve System', short: 'the Federal Reserve', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  nyfedfred: { publisher: 'Federal Reserve Bank of New York', short: 'the New York Fed', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  freddie: { publisher: 'Freddie Mac (Primary Mortgage Market Survey)', short: 'Freddie Mac', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  tsy: { publisher: 'US Department of the Treasury (Federal Reserve H.15)', short: 'the US Treasury (Federal Reserve H.15)', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  g19: { publisher: 'Board of Governors of the Federal Reserve System (G.19)', short: 'the Federal Reserve (G.19)', srcName: 'FRED, Federal Reserve Bank of St. Louis' },
  fiscal: { publisher: 'US Department of the Treasury, Bureau of the Fiscal Service', short: 'Treasury Fiscal Data', srcName: 'Treasury Fiscal Data API' },
  ecb: { publisher: 'European Central Bank', short: 'the European Central Bank', srcName: 'ECB Data Portal API' },
  boe: { publisher: 'Bank of England', short: 'the Bank of England', srcName: 'Bank of England Database' },
  boc: { publisher: 'Bank of Canada', short: 'the Bank of Canada', srcName: 'Bank of Canada Valet API' },
  riks: { publisher: 'Sveriges Riksbank', short: 'the Riksbank', srcName: 'Riksbank SWEA API' },
  bcb: { publisher: 'Banco Central do Brasil', short: 'the Banco Central do Brasil', srcName: 'Banco Central do Brasil SGS API' },
};

const rows = [];
const add = (r) => rows.push({ none: [], any: [], needGeo: false, ...r, ...P[r.pub] });

// ---------- New York Fed reference rates ----------
add({ id: 'us_sofr', name: 'Secured Overnight Financing Rate (SOFR)', say: 'SOFR', geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'secured/sofr', field: 'percentRate', freq: 'daily', dp: 2, kind: 'obs', page: NYFED_PAGE('sofr'),
  all: [SOFR], none: [/\baverage|\bavg\b|\bindex\b|\bterm sofr\b|\b\d+ (day|month|year)\b/], any: [/\bovernight\b/] });
for (const [d, alt] of [[30, '1 month|one month'], [90, '3 month|three month'], [180, '6 month|six month']]) {
  add({ id: `us_sofr_avg_${d}`, name: `${d} day Average SOFR`, say: `The ${d} day average of SOFR`, geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'secured/sofrai', field: `average${d}day`, freq: 'daily', dp: 5, kind: 'obs', page: NYFED_PAGE('sofr-averages-and-index'),
    all: [SOFR, new RegExp(`\\b(${d} day|${alt})\\b`)], none: [/\bterm sofr\b/], any: [/\baverage|\bavg\b/] });
}
add({ id: 'us_effr', name: 'Effective Federal Funds Rate (EFFR)', say: 'The effective federal funds rate', geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'unsecured/effr', field: 'percentRate', freq: 'daily', dp: 2, kind: 'obs', page: NYFED_PAGE('effr'),
  all: [/\beffr\b|\bfederal funds\b/], none: [/\btarget\b|\brange\b|\bupper\b|\blower\b|\bbound\b|\bfomc\b/], any: [/\beffective\b/],
  dflt: (t) => /\beffective\b|\beffr\b/.test(t) ? null : 'You asked for the federal funds rate, so this is the effective rate. The Federal Reserve also sets a target range for it.' });
add({ id: 'us_obfr', name: 'Overnight Bank Funding Rate (OBFR)', say: 'The overnight bank funding rate', geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'unsecured/obfr', field: 'percentRate', freq: 'daily', dp: 2, kind: 'obs', page: NYFED_PAGE('obfr'),
  all: [/\bobfr\b|\bovernight bank funding\b/] });
add({ id: 'us_tgcr', name: 'Tri Party General Collateral Rate (TGCR)', say: 'The tri party general collateral rate', geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'secured/tgcr', field: 'percentRate', freq: 'daily', dp: 2, kind: 'obs', page: NYFED_PAGE('tgcr'),
  all: [/\btgcr\b|\btri ?party general collateral\b/] });
add({ id: 'us_bgcr', name: 'Broad General Collateral Rate (BGCR)', say: 'The broad general collateral rate', geo: 'us', pub: 'nyfed', src: 'nyfed', key: 'secured/bgcr', field: 'percentRate', freq: 'daily', dp: 2, kind: 'obs', page: NYFED_PAGE('bgcr'),
  all: [/\bbgcr\b|\bbroad general collateral\b/] });

// ---------- Federal Reserve rates read from FRED ----------
add({ id: 'us_prime', name: 'Bank Prime Loan Rate', say: 'The US bank prime loan rate', geo: 'us', pub: 'h15', src: 'fred', key: 'DPRIME', freq: 'daily', kind: 'set', page: FRED_PAGE('DPRIME'),
  all: [/\bprime\b/], none: [/\bsub ?prime\b/], any: [/\bbank prime\b|\bprime loan\b|\bprime lending\b|\bwsj\b|\bwall street journal\b/], needGeo: false,
  dflt: (t) => /\bwsj\b|\bwall street journal\b/.test(t) ? 'The Wall Street Journal prime rate is not published as open data, so this is the Federal Reserve bank prime loan rate, which follows the same rule and normally matches it.' : null });
add({ id: 'us_fed_target', name: 'Federal Funds Target Range', say: 'The federal funds target range', geo: 'us', pub: 'fomc', src: 'fred', key: 'DFEDTARU', keyLow: 'DFEDTARL', freq: 'daily', kind: 'set', page: FRED_PAGE('DFEDTARU'), range: true,
  all: [/\bfederal funds\b.*\b(target|range|upper|bound)\b|\b(target|range|upper|bound)\b.*\bfederal funds\b|\bfomc\b|\bfed (policy |interest |benchmark |key )?rate\b|\bfederal reserve (policy |interest |benchmark |key )?rate\b|\b(us|federal reserve|fed) policy rate\b|\bfed target\b/],
  none: [/\blower\b/, /\bdiscount\b|\bprimary credit\b|\breserve balances\b|\biorb\b|\breverse repo\b/], any: [/\btarget\b|\brange\b|\bupper\b/] });
add({ id: 'us_fed_target_low', name: 'Federal Funds Target Range, lower limit', say: 'The lower limit of the federal funds target range', geo: 'us', pub: 'fomc', src: 'fred', key: 'DFEDTARL', keyHigh: 'DFEDTARU', freq: 'daily', kind: 'set', page: FRED_PAGE('DFEDTARL'), range: true, low: true,
  all: [/\blower\b/, /\bfederal funds\b|\bfomc\b|\bfed\b|\bfederal reserve\b/, /\btarget\b|\brange\b|\bbound\b|\blimit\b/] });
add({ id: 'us_discount', name: 'Discount Window Primary Credit Rate', say: 'The Federal Reserve discount rate (primary credit)', geo: 'us', pub: 'fomc', src: 'fred', key: 'DPCREDIT', freq: 'daily', kind: 'set', page: FRED_PAGE('DPCREDIT'),
  all: [/\bdiscount (window )?rate\b|\bdiscount window\b|\bprimary credit\b/], none: [/\bcanada\b/] });
add({ id: 'us_iorb', name: 'Interest Rate on Reserve Balances (IORB)', say: 'The interest rate on reserve balances', geo: 'us', pub: 'fomc', src: 'fred', key: 'IORB', freq: 'daily', kind: 'set', page: FRED_PAGE('IORB'),
  all: [/\biorb\b|\bioer\b|\binterest (rate )?on (excess )?reserves?( balances)?\b|\breserve balances\b|\bon (excess )?reserves\b/] });
add({ id: 'us_onrrp', name: 'Overnight Reverse Repurchase Agreement Award Rate', say: 'The overnight reverse repo award rate', geo: 'us', pub: 'nyfedfred', src: 'fred', key: 'RRPONTSYAWARD', freq: 'daily', kind: 'set', page: FRED_PAGE('RRPONTSYAWARD'),
  all: [/\breverse repo|\brrp\b|\bon rrp\b/] });

// Freddie Mac weekly survey
add({ id: 'us_mortgage_30', name: '30 Year Fixed Rate Mortgage Average in the United States', say: 'The Freddie Mac 30 year fixed rate mortgage average', geo: 'us', pub: 'freddie', src: 'fred', key: 'MORTGAGE30US', freq: 'weekly', kind: 'obs', page: FRED_PAGE('MORTGAGE30US'),
  all: [/\bmortgage|\bfreddie\b|\bpmms\b/], none: [OTHER_TENOR(['30']), /\badjustable\b|\barm\b|\bjumbo\b|\bfha\b|\bva loan\b/], any: [/\b30 year\b/, /\bfixed\b/, /\bfreddie\b|\bpmms\b/],
  dflt: (t) => /\b30 year\b/.test(t) ? null : 'No term was named, so this is the 30 year fixed average. Freddie Mac also publishes a 15 year fixed average.' });
add({ id: 'us_mortgage_15', name: '15 Year Fixed Rate Mortgage Average in the United States', say: 'The Freddie Mac 15 year fixed rate mortgage average', geo: 'us', pub: 'freddie', src: 'fred', key: 'MORTGAGE15US', freq: 'weekly', kind: 'obs', page: FRED_PAGE('MORTGAGE15US'),
  all: [/\bmortgage|\bfreddie\b|\bpmms\b/, /\b15 year\b/], none: [/\badjustable\b|\barm\b/], any: [/\bfixed\b/, /\bfreddie\b|\bpmms\b/] });

// Treasury constant maturity yields (Federal Reserve H.15, from the Treasury yield curve)
const TENORS = [['DGS1MO', '1 month', ['1 month', 'one month', '4 week']], ['DGS3MO', '3 month', ['3 month', 'three month', '13 week']], ['DGS6MO', '6 month', ['6 month', 'six month', '26 week']],
  ['DGS1', '1 year', ['1 year', 'one year', '12 month', '52 week']], ['DGS2', '2 year', ['2 year']], ['DGS3', '3 year', ['3 year']], ['DGS5', '5 year', ['5 year']],
  ['DGS7', '7 year', ['7 year']], ['DGS10', '10 year', ['10 year']], ['DGS20', '20 year', ['20 year']], ['DGS30', '30 year', ['30 year']]];
for (const [key, label, words] of TENORS) {
  add({ id: `us_treasury_${label.replace(' ', '')}`, name: `Market Yield on US Treasury Securities at ${label} Constant Maturity`, say: `The ${label} US Treasury yield`, geo: 'us', pub: 'tsy', src: 'fred', key, freq: 'daily', kind: 'obs', page: FRED_PAGE(key),
    all: [TSY, new RegExp(`\\b(${words.join('|')})\\b`)], none: [AVG_TSY, /\bmortgage/, /\binflation|\btips\b|\breal yield/], any: [/\byield\b/, /\bconstant maturity\b|\bcmt\b/] });
}

// Federal Reserve G.19 consumer credit rates (published each quarter)
add({ id: 'us_credit_card', name: 'Commercial Bank Interest Rate on Credit Card Plans, All Accounts', say: 'The average credit card interest rate at US commercial banks, all accounts,', geo: 'us', pub: 'g19', src: 'fred', key: 'TERMCBCCALLNS', freq: 'quarterly', kind: 'obs', page: FRED_PAGE('TERMCBCCALLNS'),
  all: [/\bcredit cards?\b/], none: [/\bassessed\b|\bcharged interest\b|\bpaying interest\b/], any: [/\ball accounts\b/],
  dflt: (t) => /\ball accounts\b/.test(t) ? null : 'This is the rate across all credit card accounts. The Federal Reserve also publishes a higher rate for accounts that were charged interest.' });
add({ id: 'us_credit_card_assessed', name: 'Commercial Bank Interest Rate on Credit Card Plans, Accounts Assessed Interest', say: 'The average credit card interest rate at US commercial banks, accounts charged interest,', geo: 'us', pub: 'g19', src: 'fred', key: 'TERMCBCCINTNS', freq: 'quarterly', kind: 'obs', page: FRED_PAGE('TERMCBCCINTNS'),
  all: [/\bcredit cards?\b/, /\bassessed\b|\bcharged interest\b|\bpaying interest\b/] });
add({ id: 'us_personal_24', name: 'Finance Rate on Personal Loans at Commercial Banks, 24 Month Loan', say: 'The average 24 month personal loan rate at US commercial banks', geo: 'us', pub: 'g19', src: 'fred', key: 'TERMCBPER24NS', freq: 'quarterly', kind: 'obs', page: FRED_PAGE('TERMCBPER24NS'),
  all: [/\bpersonal loans?\b/], none: [OTHER_TENOR(['24', '2'])], any: [/\b24 month\b|\b2 year\b/] });
const carLoan = /\b(car|auto|automobile|vehicle|autos) (loans?|finance|financing|installment)\b|\bnew (car|auto|autos|vehicle)\b/;
for (const [m, key, isDefault] of [[60, 'RIFLPBCIANM60NM', true], [72, 'RIFLPBCIANM72NM', false], [48, 'TERMCBAUTO48NS', false]]) {
  add({ id: `us_new_car_${m}`, name: `Finance Rate on Consumer Installment Loans at Commercial Banks, New Autos ${m} Month Loan`, say: `The average ${m} month new car loan rate at US commercial banks`, geo: 'us', pub: 'g19', src: 'fred', key, freq: 'quarterly', kind: 'obs', page: FRED_PAGE(key),
    all: isDefault ? [carLoan] : [carLoan, new RegExp(`\\b${m} month\\b|\\b${m / 12} year\\b`)], none: [/\bused\b/, ...(isDefault ? [OTHER_TENOR(['60', '5'])] : [])], any: isDefault ? [/\b60 month\b|\b5 year\b/] : [],
    dflt: isDefault ? (t) => /\b60 month\b|\b5 year\b/.test(t) ? null : 'No term was named, so this is the 60 month loan. The Federal Reserve also publishes 48 and 72 month new car loan rates.' : undefined });
}

// Average interest rates on Treasury securities (Treasury Fiscal Data, monthly)
for (const [id, desc, type, say, words, none] of [
  ['us_avg_bills', 'Treasury Bills', 'Marketable', 'US Treasury bills', /\bbills?\b/, []],
  ['us_avg_notes', 'Treasury Notes', 'Marketable', 'US Treasury notes', /\bnotes?\b/, [/\bfloating\b|\bfrns?\b/]],
  ['us_avg_bonds', 'Treasury Bonds', 'Marketable', 'US Treasury bonds', /\bbonds?\b/, []],
  ['us_avg_tips', 'Treasury Inflation-Protected Securities (TIPS)', 'Marketable', 'US Treasury inflation protected securities (TIPS)', /\btips\b|\binflation protected\b/, []],
  ['us_avg_frn', 'Treasury Floating Rate Notes (FRN)', 'Marketable', 'US Treasury floating rate notes', /\bfrns?\b|\bfloating rate\b/, []],
  ['us_avg_marketable', 'Total Marketable', 'Marketable', 'all marketable US Treasury securities', /\bmarketable\b/, [/\bnon ?marketable\b/]],
  ['us_avg_nonmarketable', 'Total Non-marketable', 'Non-marketable', 'all non marketable US Treasury securities', /\bnon ?marketable\b/, []],
  ['us_avg_total_debt', 'Total Interest-bearing Debt', 'Interest-bearing Debt', 'all interest bearing US Treasury debt', /\binterest bearing debt\b|\btotal (us |federal |public |government )?debt\b|\ball (treasury |us )?(securities|debt)\b|\b(national|federal|public|us|government|treasury) debt\b/, [/\bmarketable\b/]],
]) {
  add({ id, name: `Average Interest Rate on ${desc.replace(/-/g, ' ')}`, say: `The average interest rate on ${say}`,
    geo: 'us', pub: 'fiscal', src: 'fiscal', key: desc, type, freq: 'monthly', kind: 'obs', page: 'https://fiscaldata.treasury.gov/datasets/average-interest-rates-treasury-securities/',
    all: [AVG_ANY, words], none: [...none, /\b\d+ (year|month|week|day)\b/, /\byields?\b/], any: [TSY, AVG_TSY] });
}

// ---------- European Central Bank ----------
const ECBW = /\becb\b|\beuropean central bank\b|\beuro ?(area|zone)\b|\beurosystem\b/;
add({ id: 'ea_deposit_facility', name: 'Deposit facility rate', say: 'The ECB deposit facility rate', geo: 'ea', pub: 'ecb', src: 'ecb', key: 'FM/D.U2.EUR.4F.KR.DFR.LEV', fallback: 'ECBDFR', freq: 'daily', dp: 2, kind: 'set', page: 'https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.DFR.LEV',
  all: [/\bdeposit facility\b|\bdfr\b|\b(ecb|euro area|eurozone) (policy |key |main |benchmark |interest |deposit )*rates?\b|\becb deposit\b|\bdeposit rate\b/], none: [/\bmarginal\b|\bmain refinancing\b|\brefi\b|\bmro\b|\bestr\b/], any: [ECBW, /\bdeposit facility\b/], needGeo: true,
  dflt: (t) => /\bdeposit\b|\bdfr\b/.test(t) ? null : 'The ECB sets three key rates. This is the deposit facility rate, the one that steers its policy. The main refinancing and marginal lending rates are also carried.' });
add({ id: 'ea_main_refi', name: 'Main refinancing operations rate', say: 'The ECB main refinancing operations rate', geo: 'ea', pub: 'ecb', src: 'ecb', key: 'FM/D.U2.EUR.4F.KR.MRR_FR.LEV', fallback: 'ECBMRRFR', freq: 'daily', dp: 2, kind: 'set', page: 'https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.MRR_FR.LEV',
  all: [/\bmain refinancing\b|\bmro\b|\brefi(nancing)? rate\b/], any: [ECBW] });
add({ id: 'ea_marginal_lending', name: 'Marginal lending facility rate', say: 'The ECB marginal lending facility rate', geo: 'ea', pub: 'ecb', src: 'ecb', key: 'FM/D.U2.EUR.4F.KR.MLFR.LEV', fallback: 'ECBMLFR', freq: 'daily', dp: 2, kind: 'set', page: 'https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.MLFR.LEV',
  all: [/\bmarginal lending\b|\bmlf\b/], any: [ECBW] });
add({ id: 'ea_estr', name: 'Euro short term rate (€STR)', say: 'The euro short term rate (€STR)', geo: 'ea', pub: 'ecb', src: 'ecb', key: 'EST/B.EU000A2X2A25.WT', fallback: 'ECBESTRVOLWGTTRMDMNRT', freq: 'daily', dp: 3, kind: 'obs', page: 'https://data.ecb.europa.eu/data/datasets/EST/EST.B.EU000A2X2A25.WT',
  all: [/\bestr\b|\bester\b|\beuro short term rate\b/] });

// ---------- Bank of England ----------
add({ id: 'uk_bank_rate', name: 'Bank Rate', say: 'The Bank of England Bank Rate', geo: 'uk', pub: 'boe', src: 'boe', key: 'IUDBEDR', freq: 'daily', dp: 2, kind: 'set', page: 'https://www.bankofengland.co.uk/monetary-policy/the-interest-rate-bank-rate',
  all: [/\bbank rate\b|\bbase rate\b|\b(policy|interest|benchmark|key|official) rate\b|\bboe rate\b|\bbank of england rate\b/], none: [/\bsonia\b|\bmortgage/], needGeo: true });
add({ id: 'uk_sonia', name: 'Sterling Overnight Index Average (SONIA)', say: 'SONIA', geo: 'uk', pub: 'boe', src: 'boe', key: 'IUDSOIA', freq: 'daily', dp: 4, kind: 'obs', page: 'https://www.bankofengland.co.uk/markets/sonia-benchmark',
  all: [/\bsonia\b|\bsterling overnight\b/], none: [/\bcompounded\b|\bindex\b(?! average)/] });

// ---------- Bank of Canada ----------
add({ id: 'ca_overnight_target', name: 'Target for the overnight rate', say: 'The Bank of Canada target for the overnight rate', geo: 'ca', pub: 'boc', src: 'boc', key: 'V39079', freq: 'daily', dp: 2, kind: 'set', page: 'https://www.bankofcanada.ca/core-functions/monetary-policy/key-interest-rate/',
  all: [/\b(overnight (rate )?target|target (for the )?overnight( rate)?|policy (interest )?rate|key (interest )?rate|interest rate|benchmark rate|bank of canada rate|boc rate|overnight rate)\b/], none: [/\bbank rate\b|\bprime\b|\bcorra\b|\brepo\b|\bmortgage/], needGeo: true });
add({ id: 'ca_bank_rate', name: 'Bank Rate', say: 'The Bank of Canada Bank Rate', geo: 'ca', pub: 'boc', src: 'boc', key: 'V39078', freq: 'daily', dp: 2, kind: 'set', page: 'https://www.bankofcanada.ca/rates/interest-rates/canadian-interest-rates/',
  all: [/\bbank rate\b/], needGeo: true });
add({ id: 'ca_prime', name: 'Prime rate (chartered banks)', say: 'The Canadian prime rate', geo: 'ca', pub: 'boc', src: 'boc', key: 'V80691311', freq: 'weekly', dp: 2, kind: 'set', page: 'https://www.bankofcanada.ca/rates/banking-and-financial-statistics/posted-interest-rates-offered-by-chartered-banks/',
  all: [/\bprime\b/], needGeo: true });
add({ id: 'ca_corra', name: 'Canadian Overnight Repo Rate Average (CORRA)', say: 'CORRA', geo: 'ca', pub: 'boc', src: 'boc', key: 'AVG.INTWO', freq: 'daily', dp: 2, kind: 'obs', page: 'https://www.bankofcanada.ca/rates/interest-rates/corra/',
  all: [/\bcorra\b|\bcanadian overnight repo\b/] });

// ---------- Sveriges Riksbank ----------
add({ id: 'se_policy_rate', name: 'Policy rate', say: 'The Riksbank policy rate', geo: 'se', pub: 'riks', src: 'riks', key: 'SECBREPOEFF', freq: 'daily', dp: 2, kind: 'set', page: 'https://www.riksbank.se/en-gb/monetary-policy/the-policy-rate/',
  all: [/\b(policy|repo|key|interest|benchmark|riksbank) rate\b|\breporanta\b|\bstyrranta\b|\briksbank\b/], none: [/\bmortgage/], needGeo: true });

// ---------- Banco Central do Brasil ----------
add({ id: 'br_selic_target', name: 'Selic target rate (Copom)', say: 'The Brazil Selic target rate', geo: 'br', pub: 'bcb', src: 'bcb', key: '432', freq: 'daily', dp: 2, kind: 'set', page: 'https://www.bcb.gov.br/controleinflacao/historicotaxasjuros',
  all: [/\bselic\b|\b(policy|key|interest|benchmark) rate\b|\bcopom\b/], none: [/\beffective\b|\bdaily\b|\bover\b|\bannuali[sz]ed\b|\bmortgage/], needGeo: true });
add({ id: 'br_selic_effective', name: 'Selic rate, annualised (base 252)', say: 'The annualised effective Selic rate', geo: 'br', pub: 'bcb', src: 'bcb', key: '1178', freq: 'daily', dp: 2, kind: 'obs', page: 'https://www.bcb.gov.br/estabilidadefinanceira/selicdadosdiarios',
  all: [/\bselic\b/, /\beffective\b|\bdaily\b|\bover\b|\bannuali[sz]ed\b/] });

export const INSTRUMENTS = rows;
export const byId = (id) => rows.find((r) => r.id === id);
