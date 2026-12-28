// Market value in US dollars of a company, a coin or token, or a whole stock market.
// Whole markets: World Bank. Coins: CoinPaprika, with a second public source as a cross check only.
// ASX companies: the exchange's own published figure, converted at the European Central Bank rate.
// US companies: SEC share count times a public share price. Never estimates, never averages.
import { pickText, extract, takeYear, RX, isCryptoGlobal, MARKET_FILLER, stripTokenWords, stripShareWords, stripAsxWords, symbolShaped } from './resolve.mjs';
import { warmMarkets, warmMarketData, listReady, findPlace, place, marketValue, INDICATOR, PAGE_URL as WB_PAGE } from './markets.mjs';
import { warmTokens, findCoin, coinsWithSymbol, tokensReady, coinTicker, cryptoGlobal, tickerUsers, TICKER_URL, PAGE_URL as COIN_PAGE, GLOBAL_URL, CHECK_URL } from './tokens.mjs';
import { findUSWanted, usFigure, warmCompanies, PRICE_URL, NASDAQ_SUMMARY_URL, MAX_SHARE_AGE_LABEL } from './us.mjs';
import { warmBook } from './book.mjs';
import { parseAsset, agrees } from './names.mjs';
import { findAsx, asxFigure, warmAsxList } from './asx.mjs';
import { usdWords, moneyWords, whole, price, plain, dayWords, timeWords, isoZ, shortForm } from './net.mjs';

const COVERED = 'We cover companies listed in the US or on the ASX, coins and tokens, and the whole stock market of a country.';
const REFUSAL = {
  missing_asset: [400, 'Name a company, a coin or a country\'s stock market, for example Apple, Bitcoin or Tanzania\'s listed domestic stock market.'],
  unknown_asset: [404, `We could not find that among US listed companies, ASX companies, coins or national stock markets. Companies listed only elsewhere, such as in London or Tokyo, and private companies are not covered.`],
  unknown_token: [404, 'We could not find that coin or token.'],
  not_covered: [404, `That kind of asset is not covered. ${COVERED}`],
  foreign_listing: [404, `That company reports to the US regulator as a foreign company, so its US shares stand for shares listed elsewhere and we do not compute its value. ${COVERED}`],
  unlisted_company: [404, `That company has no shares listed on a US exchange. ${COVERED}`],
  unlisted_share_class: [404, 'That company has a share class that does not trade on an exchange, so its full market value cannot be priced from public share prices, and we do not give a partial figure.'],
  stale_shares: [404, 'The latest share count this company filed is too old to use, so we do not give a figure.'],
  exchange_not_country: [404, 'We give the value of all listed domestic companies by country, from the World Bank, not figures for single exchanges. Ask by country, for example Tanzania\'s listed domestic stock market.'],
  no_country: [404, 'Name the country whose stock market you mean, for example Kenya or Japan.'],
  no_value: [404, 'The World Bank publishes no market value of listed domestic companies for that country.'],
  no_value_year: [404, 'The World Bank has no market value of listed domestic companies for that country in that year.'],
  no_figure: [404, 'The source has no market value for that asset right now.'],
  price_unreachable: [503, 'The share price source did not respond, so no figure can be given. Please try again shortly.'],
  unreachable: [503, 'A data source did not respond. Please try again shortly.'],
};
export const refusal = (reason, sentence) => { const [status, error] = REFUSAL[reason] || REFUSAL.unknown_asset; return { status, body: { error: sentence || error, reason } }; };
const refuse = (reason, internal, sentence) => ({ ...refusal(reason, sentence), internal });

const pct = (a, b) => Math.abs(a - b) / b;
const dispSym = (s) => s.replace(/-/g, '.');

// ---------- whole markets ----------
async function answerMarket(id, year, { exchangeNamed = false } = {}) {
  const p = place(id);
  const r = await marketValue(id, year);
  const where = p.agg ? (id === 'WLD' ? 'the world' : `${p.display} (a World Bank group of countries)`) : p.display;
  if (!r.ok) {
    if (r.reason === 'unreachable') return refuse('unreachable', `World Bank did not answer for ${id}`);
    if (r.reason === 'no_value_year') return refuse('no_value_year', `no ${year} value for ${id}`, `The World Bank has no market value of listed domestic companies for ${where} in ${year}.${r.latestYear ? ` The latest year it publishes is ${r.latestYear}.` : ''}`);
    return refuse('no_value', `no value at all for ${id}`, `The World Bank publishes no market value of listed domestic companies for ${where}.`);
  }
  const lead = year ? `At the end of ${r.year}` : `At the end of ${r.year}, the latest year the World Bank publishes`;
  const scope = p.agg ? `the listed domestic companies across ${where}` : `the listed domestic companies of ${where}`;
  const s1 = `${lead}, ${scope} had a combined market capitalisation of ${usdWords(r.value)}.`;
  const s2 = exchangeNamed
    ? `This is the World Bank figure for all listed domestic companies in ${where}, not a figure published by the exchange you named. Source: World Bank.`
    : `Source: World Bank, indicator ${INDICATOR} (market capitalization of listed domestic companies, current US dollars).`;
  const m = [`Year ${r.year}`];
  if (r.extra.pctGdp != null) m.push(`market capitalisation ${(+r.extra.pctGdp.toFixed(1))} percent of GDP`);
  if (r.extra.listed != null) m.push(`${plain(r.extra.listed)} listed domestic companies`);
  if (r.updated) m.push(`World Bank data last updated ${dayWords(r.updated)}`);
  const limitations = ['This is a year end figure. It does not move with daily prices.'];
  if (!year) limitations.push(`No year was asked, so the latest year the World Bank publishes (${r.year}) is given.`);
  if (exchangeNamed) limitations.push('The figure covers every listed domestic company in the country, which may include more than one exchange.');
  if (p.agg) limitations.push('A World Bank group total adds up only the countries in the group that report a figure.');
  const src = { name: `World Bank, ${INDICATOR}`, url: WB_PAGE(id) };
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence: year ? 0.95 : 0.85,
      asset: `${p.agg ? p.name : p.name.split(',')[0]}, listed domestic companies`, kind: 'market',
      market_cap_usd: r.value, volume_24h_usd: null, metrics: m.join('; '), as_of: `${r.year}-12-31`, basis: 'published', inputs: null,
      source: src, sources: [src, { name: 'World Bank API', url: r.url }], limitations,
    },
    internal: `market ${id} ${r.year}${year ? ' (asked)' : ' (latest)'}`,
  };
}

async function answerCryptoGlobal() {
  const r = await cryptoGlobal();
  if (!r.ok) return refuse('unreachable', 'crypto global did not answer');
  const g = r.g, ms = g.last_updated * 1000;
  const s1 = `The whole crypto market had a combined market capitalisation of ${usdWords(g.market_cap_usd)} at ${timeWords(ms)}.`;
  const s2 = `That covers ${plain(g.cryptocurrencies_number)} coins and tokens, with ${usdWords(g.volume_24h_usd)} traded over the last 24 hours. Source: CoinPaprika.`;
  const src = { name: 'CoinPaprika, global market figure', url: GLOBAL_URL };
  const m = [`Bitcoin share of the total ${g.bitcoin_dominance_percentage} percent`, `change over 24 hours ${g.market_cap_change_24h >= 0 ? 'up' : 'down'} ${Math.abs(g.market_cap_change_24h)} percent`, `${plain(g.cryptocurrencies_number)} coins and tokens counted`];
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence: 0.9, asset: 'All cryptocurrencies, total market', kind: 'market',
      market_cap_usd: g.market_cap_usd, volume_24h_usd: typeof g.volume_24h_usd === 'number' ? g.volume_24h_usd : null, metrics: m.join('; '),
      as_of: isoZ(ms), basis: 'published', inputs: null, source: src, sources: [src],
      limitations: ['The total counts only the coins and tokens this source tracks.'],
    },
    internal: 'crypto global',
  };
}

// ---------- coins ----------
async function answerToken(coin, how, notes = []) {
  const r = await coinTicker(coin);
  if (!r.ok) return refuse(r.reason === 'unreachable' ? 'unreachable' : 'no_figure', `coin ${coin.id}: ${r.reason}`);
  const t = r.t, u = t.quotes.USD || {};
  const cap = u.market_cap;
  if (typeof cap !== 'number' || !(cap > 0)) return refuse('no_figure', `coin ${coin.id} has no market cap`, `The source publishes no market value for ${t.name} (${t.symbol}).`);
  const ms = Date.parse(t.last_updated);
  const s1 = `${t.name} (${t.symbol}) has a market capitalisation of ${usdWords(cap)} at ${timeWords(ms)}.`;
  const vol = typeof u.volume_24h === 'number' ? u.volume_24h : null;
  const s2 = `${vol != null ? `It traded ${usdWords(vol)} over the last 24 hours and ranks ${t.rank} by market value. ` : `It ranks ${t.rank} by market value. `}Source: CoinPaprika.`;
  const limitations = [...notes];
  let confidence = 0.9;
  const sources = [{ name: 'CoinPaprika', url: TICKER_URL(coin.id) }];
  if (r.ck) {
    const d = pct(r.ck.cap, cap);
    sources.push({ name: 'Second public crypto price source (cross check only)', url: CHECK_URL(t.symbol) });
    if (d <= 0.02) confidence = 0.95;
    else if (d > 0.05) { confidence = 0.75; limitations.push(`A second public source shows a market value ${Math.round(d * 100)} percent different (${usdWords(r.ck.cap)}). The figure given is the first source's, not an average.`); }
  } else limitations.push('The second public source did not answer in time, so the figure is from one source.');
  if (notes.length) confidence = Math.min(confidence, 0.8);
  const users = tickerUsers(t.symbol);
  if (how === 'symbol' && users > 1) limitations.push(`${users} listed coins use the ticker ${t.symbol}. This answer is for ${t.name}, the largest of them by market value.`);
  const m = [`Price ${price(u.price)} US dollars`, `rank ${t.rank}`];
  if (t.total_supply) m.push(`total supply ${plain(Math.round(t.total_supply))} ${t.symbol}`);
  if (t.max_supply) m.push(`maximum supply ${plain(Math.round(t.max_supply))} ${t.symbol}`);
  if (typeof u.percent_change_24h === 'number') m.push(`price change over 24 hours ${u.percent_change_24h >= 0 ? 'up' : 'down'} ${Math.abs(+u.percent_change_24h.toFixed(2))} percent`);
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence, asset: `${t.name} (${t.symbol})`, kind: 'token',
      market_cap_usd: cap, volume_24h_usd: vol, metrics: m.join('; '), as_of: isoZ(ms), basis: 'published', inputs: null,
      source: { name: 'CoinPaprika', url: COIN_PAGE(coin.id) }, sources, limitations,
    },
    internal: `token ${coin.id} by ${how}${r.ck ? ` check ${(pct(r.ck.cap, cap) * 100).toFixed(2)}%` : ' no check'}`,
  };
}

// ---------- companies ----------
async function answerAsx(code, nowMs) {
  const r = await asxFigure(code, nowMs);
  if (!r.ok) return refuse(r.reason, r.internal);
  const s1 = `${r.name} (${r.code}) on the ASX has a market capitalisation of ${usdWords(r.usd)}, converted from the exchange's figure of ${moneyWords(r.aud, 'Australian dollars')}.`;
  const s2 = `The rate is the European Central Bank reference rate of ${r.rate} US dollars per Australian dollar for ${dayWords(r.rateDate)}, and the share price behind it is as of ${timeWords(Date.parse(r.asOf))}. Source: ASX.`;
  const src = { name: 'ASX company header (published market value)', url: r.url };
  const sources = [src];
  if (r.rateSource) sources.push(r.rateSource);
  const limitations = [`The exchange publishes the value in Australian dollars. It was converted at the reference rate for ${dayWords(r.rateDate)}.`];
  if (r.marketState === 'open') limitations.push('The market is open and exchange prices are about 20 minutes delayed.');
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence: 0.95, asset: `${r.name} (${r.code})`, kind: 'company',
      market_cap_usd: r.usd, volume_24h_usd: null,
      metrics: [`Market capitalisation ${whole(r.aud)} Australian dollars`, `last price ${r.priceAud} Australian dollars`, `rate ${r.rate} US dollars per Australian dollar (European Central Bank, ${dayWords(r.rateDate)})`, `market ${r.marketState}`].join('; '),
      as_of: r.asOf, basis: 'published', inputs: null, source: src, sources, limitations,
    },
    internal: `asx ${r.code}`,
  };
}

// Confidence for a US company, by a fixed rule:
// 0.85 share count times price, every class priced; 0.8 the same but a bracket ticker and the name disagreed, or the
// price feed was down and the last good price is used; 0.75 a class that does not trade is counted at the price of the
// traded class; 0.6 the share count is more than 200 days old, or the filer is a foreign filer with a directly listed share.
async function answerUs(found, nowMs) {
  let r;
  try { r = await usFigure(found, nowMs); } catch (e) { return refuse('unreachable', `us route threw: ${e.message}`); }
  if (!r.ok) {
    if (r.reason === 'stale_shares') return refuse(r.reason, r.internal, `The latest share count ${r.name} filed with the SEC is too old to use, so we do not give a figure.`);
    if (r.reason === 'foreign_listing' && r.mismatch) return refuse(r.reason, r.internal, `${r.name} reports to the US regulator as a foreign company, and the value worked out from the share count in its report is far from the figure a second public source gives, so we do not give a value.`);
    if (r.reason === 'foreign_listing') return refuse(r.reason, r.internal, `${r.name} reports to the US regulator as a foreign company, and its US shares are receipts for shares listed elsewhere, so we do not compute its value. ${COVERED}`);
    return refuse(r.reason, r.internal);
  }
  if (r.adr) return answerAdr(found, r, nowMs);
  const parts = r.parts, single = parts.length === 1, p0 = parts[0];
  const latestPrice = Math.max(...parts.map((p) => p.priceMs));
  const syms = parts.map((p) => dispSym(p.symbol)).join(', ');
  // A class with no trading symbol has no price of its own. It is counted at the price of the company's main traded
  // class, which is how a market value is usually worked out. The answer says so and gives the traded classes alone too.
  const ref = parts.find((p) => /class a\b/i.test(p.title || '')) || parts.reduce((a, p) => (p.shares > a.shares ? p : a), p0);
  const untradedShares = r.untraded.reduce((a, u) => a + u.shares, 0);
  const withUntraded = r.untraded.length > 0;
  const cap = Math.round(r.cap + untradedShares * ref.price);
  const s1 = `${r.name} (${syms}) has a market capitalisation of about ${usdWords(cap)}, based on its last share price at ${timeWords(latestPrice)}.`;
  const s2 = single && !withUntraded
    ? `That is ${whole(p0.shares)} shares outstanding on ${dayWords(p0.asOf)}, from its SEC filing, times ${price(p0.price)} US dollars a share.`
    : `That adds up ${withUntraded ? '' : 'its listed classes, '}${parts.map((p) => `${whole(p.shares)} ${dispSym(p.symbol)} shares at ${price(p.price)} US dollars`).join(' plus ')}${withUntraded ? ` plus ${r.untraded.map((u) => `${whole(u.shares)} ${u.label} shares that do not trade, counted at the ${dispSym(ref.symbol)} price`).join(' plus ')}` : ''}, with share counts from its SEC filing for ${dayWords(p0.asOf)}.`;
  const priceSrc = (s) => ({ name: 'Public share price feed (not the exchange)', url: PRICE_URL(s) });
  const limitations = [...(found.notes || [])];
  if (r.shareNote) limitations.push(r.shareNote);
  limitations.push('The share count is from the cover of the latest quarterly or annual report, so today\'s count may differ slightly.');
  for (const u of r.untraded) limitations.push(`The ${u.label} class (${whole(u.shares)} shares on ${dayWords(u.asOf)}) does not trade on an exchange, so it has no price of its own. It is counted at the ${dispSym(ref.symbol)} price, the usual way a market value is worked out. The traded classes alone come to ${usdWords(r.cap)}.`);
  for (const p of parts) if (p.check && pct(p.check, p.price) > 0.03) limitations.push(`The exchange's own quote for ${dispSym(p.symbol)} (${price(p.check)} US dollars) was more than 3 percent away from the price used, which can happen outside regular trading hours.`);
  if (parts.some((p) => p.priceOld)) limitations.push('The price feed did not answer, so the last price it gave us earlier is used.');
  else if (nowMs - latestPrice > 4 * 86400000) limitations.push('The last share price is more than four days old.');
  if (r.ageDays > MAX_SHARE_AGE_LABEL) limitations.push(`The share count is ${r.ageDays} days old, because the company files its count once a year.`);
  if (r.foreign) limitations.push('This company reports to the US regulator as a foreign company. The figure uses its directly listed US share class at the US dollar price.');
  const capOff = r.capCheck != null && pct(r.capCheck, cap) > 0.25;
  if (capOff) limitations.push(checkSentence(r.capCheck));
  const capUnchecked = r.foreign && r.capCheckTried && r.capCheck == null;
  if (capUnchecked) limitations.push(UNCHECKED);
  const sources = [r.shareSource, ...parts.map((p) => priceSrc(p.symbol))];
  if (parts.some((p) => p.check)) sources.push({ name: 'Nasdaq quote (cross check only)', url: `https://api.nasdaq.com/api/quote/${p0.symbol}/info?assetclass=stocks` });
  const inputs = single
    ? { shares: p0.shares, shares_as_of: p0.asOf, shares_source: r.shareSource.url, price: p0.price, price_as_of: isoZ(p0.priceMs), price_source: PRICE_URL(p0.symbol), currency: 'USD' }
    : { shares: parts.reduce((a, p) => a + p.shares, 0), shares_as_of: p0.asOf, shares_source: r.shareSource.url, price: null, price_as_of: isoZ(latestPrice), price_source: 'one price per class, see classes', currency: 'USD',
      classes: parts.map((p) => ({ symbol: dispSym(p.symbol), title: p.title, shares: p.shares, price: p.price, price_as_of: isoZ(p.priceMs), price_source: PRICE_URL(p.symbol) })) };
  if (withUntraded) {
    inputs.untraded_classes = r.untraded.map((u) => ({ class: u.label, shares: u.shares, shares_as_of: u.asOf, counted_at_price: ref.price, counted_at_symbol: dispSym(ref.symbol) }));
    inputs.traded_classes_only_usd = r.cap;
  }
  const m = parts.map((p) => `${dispSym(p.symbol)}: ${whole(p.shares)} shares on ${dayWords(p.asOf)}, last price ${price(p.price)} US dollars at ${timeWords(p.priceMs)}${p.exchange ? ` (${p.exchange})` : ''}`);
  for (const u of r.untraded) m.push(`${u.label}: ${whole(u.shares)} shares on ${dayWords(u.asOf)}, not traded, counted at the ${dispSym(ref.symbol)} price`);
  m.push(`SEC filer ${r.secName}, CIK ${r.cik}, ${r.filing.form} filed ${dayWords(r.filing.filed)}`);
  let confidence = 0.85;
  if ((found.notes || []).length || r.shareNote || parts.some((p) => p.priceOld)) confidence = 0.8;
  if (withUntraded) confidence = 0.75;
  if (r.ageDays > MAX_SHARE_AGE_LABEL || r.foreign) confidence = 0.6;
  if (capOff) { confidence = 0.5; sources.push({ name: 'Nasdaq summary (cross check only)', url: NASDAQ_SUMMARY_URL(dispSym(p0.symbol)) }); }
  if (capUnchecked) confidence = 0.5;
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence, asset: `${r.name} (${syms})`, kind: 'company',
      market_cap_usd: cap, volume_24h_usd: null, metrics: m.join('; '), as_of: isoZ(latestPrice), basis: 'computed', inputs,
      source: { name: `Computed: SEC share count times share price`, url: r.shareSource.url }, sources, limitations,
    },
    internal: `us cik ${r.cik} ${syms}${withUntraded ? ' untraded class at traded price' : ''}${r.foreign ? ' foreign filer' : ''} | shares via ${r.via} | ms ${Object.entries(r.ms || {}).map(([k, x]) => `${k} ${x}`).join(' ')}`,
  };
}

// A foreign filer whose US line is a depositary share. Confidence 0.6 by rule; 0.5 when Nasdaq's own market value,
// read as a cross check, is more than 25 percent away.
const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const FRACTION = { 2: 'one half', 3: 'one third', 4: 'one quarter', 5: 'one fifth', 10: 'one tenth' };
const near = (x) => Math.abs(x - Math.round(x)) < 1e-6;
function underlyingNoun(title) {
  const t = String(title || '').toLowerCase();
  if (/equity\s+shares?/.test(t)) return 'equity share';
  if (/ordinary\s*shares?/.test(t)) return 'ordinary share';
  if (/common\s+(?:shares?|stock)|shares?\s+of\s+common\s+stock/.test(t)) return 'common share';
  if (/preferred|preference/.test(t)) return 'preferred share';
  return 'share';
}
function ratioPhrase(ratio, noun) {
  if (near(ratio)) { const n = Math.round(ratio); return n === 1 ? `one ${noun}` : `${n <= 20 ? SMALL[n] : whole(n)} ${noun}s`; }
  const inv = 1 / ratio;
  const art = /^[aeiou]/.test(noun) ? 'an' : 'a';
  if (near(inv)) { const k = Math.round(inv); return `${FRACTION[k] || `1/${k}`} of ${art} ${noun}`; }
  return `${+ratio.toPrecision(6)} ${noun}s`;
}
const UNCHECKED = 'A second public source for this company\'s market value did not answer in time, so this value was not cross checked.';
const checkSentence = (ck) => `A second public source puts the market value at ${usdWords(ck)}, more than 25 percent away from this figure. The figure given is the one worked out here from the SEC filing and the share price, not an average.`;
function answerAdr(found, r, nowMs) {
  const p0 = r.parts[0], a = r.adr, sym = dispSym(a.symbol);
  const noun = underlyingNoun(a.title);
  const per = ratioPhrase(a.ratio, noun);
  const many = a.classCount > 1;
  const s1 = `${r.name} (${sym}) has a market capitalisation of about ${usdWords(r.cap)}, based on its last share price at ${timeWords(p0.priceMs)}.`;
  const s2 = `That is ${whole(p0.shares)} ${many ? 'shares of all its classes' : `${noun}s`} outstanding on ${dayWords(p0.asOf)}, from its SEC filing, at ${per} for each US depositary share, times ${price(p0.price)} US dollars a depositary share.`;
  const limitations = [`This company reports to the US regulator as a foreign company. Its US shares are depositary shares, each standing for ${per}, as its annual report states.`];
  if (many) limitations.push(`The company has ${SMALL[a.classCount] || whole(a.classCount)} share classes, and every class is counted at the depositary share price.`);
  limitations.push(...(found.notes || []));
  limitations.push('The share count is from the cover of the latest annual report, so today\'s count may differ slightly.');
  if (p0.priceOld) limitations.push('The price feed did not answer, so the last price it gave us earlier is used.');
  else if (nowMs - p0.priceMs > 4 * 86400000) limitations.push('The last share price is more than four days old.');
  if (r.ageDays > MAX_SHARE_AGE_LABEL) limitations.push(`The share count is ${r.ageDays} days old, because the company files its count once a year.`);
  const off = r.capCheck != null && pct(r.capCheck, r.cap) > 0.25;
  if (off) limitations.push(checkSentence(r.capCheck));
  const unchecked = r.capCheck == null;
  if (unchecked) limitations.push(UNCHECKED);
  const sources = [r.shareSource, { name: 'Public share price feed (not the exchange)', url: PRICE_URL(a.symbol) }];
  if (r.capCheck != null) sources.push({ name: 'Nasdaq summary (cross check only)', url: NASDAQ_SUMMARY_URL(sym) });
  const m = [
    `${sym}: ${whole(p0.shares)} underlying shares on ${dayWords(p0.asOf)}, ${+a.ratio.toPrecision(6)} for each depositary share, so ${whole(a.depShares)} depositary shares, last price ${price(p0.price)} US dollars at ${timeWords(p0.priceMs)}`,
    `SEC filer ${r.secName}, CIK ${r.cik}, ${r.filing.form} filed ${dayWords(r.filing.filed)}`,
  ];
  if (r.capCheck != null) m.push(`Nasdaq market value ${usdWords(r.capCheck)} (cross check only)`);
  return {
    status: 200,
    body: {
      answer: `${s1} ${s2}`, verdict: s1, confidence: off || unchecked ? 0.5 : 0.6, asset: `${r.name} (${sym})`, kind: 'company',
      market_cap_usd: r.cap, volume_24h_usd: null, metrics: m.join('; '), as_of: isoZ(p0.priceMs), basis: 'computed',
      inputs: { shares: p0.shares, shares_as_of: p0.asOf, shares_source: r.shareSource.url, price: p0.price, price_as_of: isoZ(p0.priceMs), price_source: PRICE_URL(a.symbol), currency: 'USD',
        depositary: { symbol: sym, underlying_per_depositary: a.ratio, title: a.title } },
      source: { name: 'Computed: SEC share count, depositary share count and share price', url: r.shareSource.url }, sources, limitations,
    },
    internal: `us cik ${r.cik} ${sym} foreign filer adr ratio ${a.ratio}${r.capCheck != null ? ` check ${(pct(r.capCheck, r.cap) * 100).toFixed(1)}%` : ' no check'} | shares via ${r.via} | ms ${Object.entries(r.ms || {}).map(([k, x]) => `${k} ${x}`).join(' ')}`,
  };
}

// ---------- choosing ----------
async function tryText(raw, nowMs) {
  const t0 = extract(raw);
  if (!t0) return refuse('missing_asset', 'empty text');
  if (t0.length > 256) return refuse('unknown_asset', 'text longer than 256 bytes after extraction');
  const { year, rest: t } = takeYear(t0);
  if (isCryptoGlobal(t)) return answerCryptoGlobal();

  const listsOk = await listReady();
  const marketHint = RX.market.test(t);
  const companyHint = RX.company.test(t) || RX.usPrefix.test(t);
  const exchangeHint = RX.exchange.test(t) && !companyHint;
  if (marketHint || exchangeHint) {
    if (RX.bigUs.test(t) && !RX.usPrefix.test(t)) return refuse('exchange_not_country', 'named NYSE or Nasdaq as a market');
    if (!listsOk) return refuse('unreachable', 'World Bank country list not loaded');
    const pl = findPlace(t, { codes: true });
    if (pl) return answerMarket(pl.id, year, { exchangeNamed: RX.exchange.test(t) });
    return RX.exchange.test(t) ? refuse('exchange_not_country', 'exchange without a country') : refuse('no_country', 'market words without a country');
  }
  // A country on its own, or with plain market words ("Japan", "Kenyan equities").
  if (listsOk && !companyHint) {
    const pl = findPlace(t);
    if (pl && (pl.whole || pl.restWords.every((w) => MARKET_FILLER.has(w)))) return answerMarket(pl.id, year);
  }

  // ---- a company, a coin or a token ----
  // Fixed rule for the kind. Company wins when the text has a legal ending (Inc, Corp, Ltd and so on), an exchange
  // in brackets (NYSE: IBM), a CIK, or a prefix such as "NYSE:". Token wins when the text has a coin word. Otherwise
  // a coin is taken first when the name is a coin ranked in the top 500, or the bracket symbol is a coin symbol whose
  // coin name agrees with the name (top 1000), or a bare ticker is a coin ranked in the top 100. Then US companies,
  // then ASX companies, then any coin ranked in the top 1000.
  const P = parseAsset(t);
  const usExch = !!P.exch && P.exch !== 'ASX';
  const co = companyHint || usExch || !!P.cik || RX.company.test(P.name);
  const tokenHint = RX.token.test(P.name) && !co;
  if (tokenHint) {
    const s = stripTokenWords(P.name);
    const c = (await findCoin(s, 'name').catch(() => null)) || (P.ticker ? await bestSymbolCoin(P.ticker, s) : null) || (await findCoin(s.replace(/^\$/, ''), 'symbol').catch(() => null));
    return c ? answerToken(c, c.name.toLowerCase() === s.toLowerCase() ? 'name' : 'symbol') : refuse('unknown_token', `no coin for ${s}`);
  }

  if (P.exch === 'ASX' || (RX.asx.test(t) && !RX.usPrefix.test(t))) {
    const s = P.exch === 'ASX' && (P.ticker || P.name) ? (P.ticker || stripAsxWords(stripShareWords(P.name))) : stripAsxWords(stripShareWords(t));
    const a = await findAsx(s, { hinted: true });
    return a ? answerAsx(a.code, nowMs) : refuse('unknown_asset', `asx hint but no code for ${s}`, 'That company is not listed on the ASX.');
  }

  let s = stripShareWords(P.name).replace(/^\$/, '').trim();
  if (!s && !P.ticker && !P.cik) { s = stripShareWords(t).replace(/^\$/, ''); if (!s) return refuse('missing_asset', 'only filler words'); }
  const bare = P.name === P.bare ? '' : stripShareWords(P.bare);
  let coinErr = false, lateCoin = null;
  if (!co) {
    const tk = await tokenStage(s, P.ticker, () => { coinErr = true; });
    if (tk && tk.coin) return answerToken(tk.coin, tk.how, tk.notes);
    lateCoin = tk && tk.later || null;
  }
  let us = null, usDown = false;
  const plainSym = !P.ticker && !P.cik && /^[A-Za-z]{1,5}(?:[.\-][A-Za-z]{1,2})?$/.test(s);
  const wantUS = { name: s, ticker: P.ticker || (plainSym ? s : null), cik: P.cik, either: plainSym || !!(P.exch && !s) };
  try { us = await findUSWanted(wantUS); } catch { usDown = true; }
  if ((!us || us.status === 'none') && !usDown && bare && bare !== s) { try { us = await findUSWanted({ name: bare, ticker: P.ticker, either: false }); } catch { usDown = true; } }
  if (us && (us.status === 'found' || us.status === 'foreignfiler')) {
    const ans = await answerUs(us, nowMs);
    if (ans.status === 200 || us.status === 'found') return ans;
    // A foreign filer with no figure: the other kinds of asset get their turn, and if none fits, its own refusal is given.
    us = { status: 'foreign', name: us.name, form: us.form, ans };
  }
  const asxText = s || P.ticker || '';
  const a = asxText ? await findAsx(asxText).catch(() => null) : null;
  if (a && (!usDown || a.code === asxText.toUpperCase())) return answerAsx(a.code, nowMs);
  if (!co) {
    const late = lateCoin || (await findCoin(s, 'name').catch(() => null)) || (symbolShaped(s) ? await findCoin(s, 'symbol').catch(() => null) : null) || (P.ticker ? await bestSymbolCoin(P.ticker, s) : null);
    if (late && late.rank <= 1000) return answerToken(late, late.name.toLowerCase() === s.toLowerCase() ? 'name' : 'symbol');
  }
  if (us && us.status === 'foreign' && us.ans) return us.ans;
  if (us && us.status === 'foreign') return refuse('foreign_listing', `${us.name} files ${us.form}`, `${us.name} reports to the US regulator as a foreign company, so its US shares stand for shares listed elsewhere and we do not compute its value. ${COVERED}`);
  if (us && us.status === 'unlisted') return refuse('unlisted_company', `${us.name} has no tickers or periodic reports`);
  if (usDown) return refuse('unreachable', 'SEC company lookup did not answer');
  if (coinErr && !co) return refuse('unreachable', 'coin lookup did not answer');
  return refuse('unknown_asset', `nothing matched ${s}`);
}

// The best coin for a bracket symbol whose coin name agrees loosely with the name given. Top 1000 only.
async function bestSymbolCoin(sym, name) {
  let list = coinsWithSymbol(sym).filter((c) => c.rank <= 1000);
  if (!list.length && !tokensReady()) { const c = await findCoin(sym, 'symbol').catch(() => null); list = c ? [c] : []; }
  if (!list.length) return null;
  if (!name) return list[0].rank <= 100 ? list[0] : null;
  return list.find((c) => agrees(name, c.name)) || null;
}

// Coin stage for a name with or without a bracket symbol. -> { coin, how, notes } | { later } | null
async function tokenStage(name, ticker, onErr) {
  const byName = name ? await findCoin(name, 'name').catch(() => { onErr(); return null; }) : null;
  const nameCoin = byName && byName.rank <= 500 ? byName : null;
  if (ticker) {
    const bySym = await bestSymbolCoin(ticker, name).catch(() => null);
    if (nameCoin && nameCoin.symbol === ticker.toUpperCase()) return { coin: nameCoin, how: 'name', notes: [] };
    if (bySym) return { coin: bySym, how: nameCoin ? 'symbol' : 'symbol', notes: nameCoin && nameCoin.id !== bySym.id ? [`The name and the symbol in brackets point to different coins. The symbol ${ticker.toUpperCase()} was used.`] : [] };
    // The symbol is no coin that agrees with the name: leave it to the company lookup, keep the name coin as a last choice.
    return nameCoin ? { later: nameCoin } : null;
  }
  if (nameCoin) return { coin: nameCoin, how: 'name', notes: [] };
  if (name && symbolShaped(name)) {
    const bySym = await findCoin(name, 'symbol').catch(() => { onErr(); return null; });
    if (bySym && bySym.rank <= 100) return { coin: bySym, how: 'symbol', notes: [] };
  }
  return null;
}

// ---------- several assets in one text ----------
const MAX_LIST = 8;
const tidyPart = (s) => s.replace(/^\s*(?:and|&)\s+/i, '').replace(/^[\s,]+|[\s,]+$/g, '').trim();
export function splitList(text) {
  return String(text || '').split(/;|\r?\n|\s\|\s/).map(tidyPart).filter(Boolean);
}
// Second reading for one text that matched nothing: "A and B", "A & B", "A, B, C". A comma before a legal ending
// ("Hasbro, Inc.") does not split.
export function splitLoose(text) {
  const t = extract(text);
  return t.split(/\s+(?:and|&)\s+|,(?!\s*(?:inc|ltd|llc|corp|co|plc|lp|sa|nv|ag|s\.a|n\.v)\b\.?)/i).map(tidyPart).filter(Boolean);
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
const LEGAL_ABBR = /(?:^|\s)(?:inc|co|corp|ltd|plc|no|st|s\.a|n\.v)$/i;
function firstSentence(s) {
  const x = String(s || '').trim();
  const rx = /[.!?](?=\s+[A-Z]|$)/g;
  let m;
  while ((m = rx.exec(x))) if (!LEGAL_ABBR.test(x.slice(0, m.index))) return x.slice(0, m.index + 1);
  return x;
}
// A refusal's first sentence, to follow "No figure for X:".
function whyWords(error) {
  return firstSentence(error).replace(/^That (?:company|coin or token|coin|asset)\b/, 'it').replace(/^(?:That|We|The|A|No|Name|This)\b/, (w) => w.toLowerCase());
}
const amountWords = (v) => (shortForm(v) ? `${shortForm(v)} US dollars` : `${whole(v)} US dollars`);
const KIND_NOUN = { company: ['company', 'companies'], token: ['coin', 'coins'], market: ['market', 'markets'] };

async function answerList(parts, one) {
  const res = await pool(parts, 2, one);
  const items = parts.map((asked, i) => {
    const r = res[i], ok = r.status === 200, b = r.body;
    return { asked, asset: ok ? b.asset : null, kind: ok ? b.kind : null, market_cap_usd: ok ? b.market_cap_usd : null, as_of: ok ? b.as_of : null, reason: ok ? null : (b.reason || 'unknown_asset') };
  });
  const got = res.map((r, i) => ({ r, i })).filter((x) => x.r.status === 200);
  const n = parts.length, k = got.length;
  const internal = `list ${n} parts, ${k} answered | ${res.map((r) => r.internal || '').join(' | ')}`;
  if (!k) {
    if (res.every((r) => r.status === 503)) return refuse('unreachable', internal, 'A data source did not respond, so none of the named assets could be valued. Please try again shortly.');
    return refuse('unknown_asset', internal, `None of the named assets could be valued: ${parts.map((p) => extract(p) || p).join('; ')}.`);
  }
  const sum = got.reduce((a, x) => a + x.r.body.market_cap_usd, 0);
  const kinds = [...new Set(got.map((x) => x.r.body.kind))];
  const kind = kinds.length === 1 ? kinds[0] : 'mixed';
  const [sg, pl] = KIND_NOUN[kind] || ['asset', 'assets'];
  let s1;
  if (k === n) s1 = `The ${n} ${pl} named come to about ${amountWords(sum)} together.`;
  else if (k > 1) s1 = `The ${k} ${pl} with a figure, of the ${n} assets named, come to about ${amountWords(sum)} together.`;
  else s1 = `Only one of the ${n} assets named has a figure, a ${sg} worth about ${amountWords(sum)}.`;
  const lines = got.map((x) => `${x.r.body.asset} is about ${amountWords(x.r.body.market_cap_usd)}.`);
  for (let i = 0; i < n; i++) if (res[i].status !== 200) lines.push(`No figure for ${extract(parts[i]) || parts[i]}: ${whyWords(res[i].body.error)}`);
  const limitations = ['The text named several assets. The value given is the sum of the ones that have a figure, and each one is listed in the answer.'];
  for (const x of got) for (const l of x.r.body.limitations || []) if (limitations.length < 10) limitations.push(`${x.r.body.asset}: ${l}`);
  const sources = [];
  for (const x of got) for (const s of x.r.body.sources || [x.r.body.source]) if (s && !sources.some((y) => y.url === s.url)) sources.push(s);
  let conf = Math.min(...got.map((x) => x.r.body.confidence));
  if (k < n) conf -= 0.1;
  conf = Math.max(0.3, Math.round(conf * 100) / 100);
  const asOf = got.map((x) => x.r.body.as_of).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const metrics = items.map((it) => (it.reason === null ? `${it.asset}: ${whole(it.market_cap_usd)} US dollars as of ${dayWords(it.as_of)}` : `${extract(it.asked) || it.asked}: no figure (${it.reason})`));
  return {
    status: 200,
    body: {
      answer: [s1, ...lines].join(' '), verdict: s1, confidence: conf, asset: got.map((x) => x.r.body.asset).join('; '), kind,
      market_cap_usd: sum, volume_24h_usd: null, metrics: metrics.join('; '), as_of: asOf, basis: 'computed',
      inputs: { assets_named: n, assets_with_figure: k }, items,
      source: { name: 'Computed: sum of the named assets, each from its own source', url: got[0].r.body.source.url }, sources, limitations,
    },
    internal,
  };
}

// q: plain object of query params. Reads `asset`, then question, query, prompt, q, text, ticker, symbol, company, name.
export async function marketCap(q, { nowMs = Date.now() } = {}) {
  q = q || {};
  const { field, text } = pickText(q);
  if (!text) return refusal('missing_asset');
  let r;
  const one = async (t) => { try { return await tryText(t, nowMs); } catch (e) { return refuse('unreachable', `threw: ${e && e.message}`); } };
  // Several assets in one text, split on semicolons, new lines or " | ". Company names can hold commas, so a comma
  // never splits here.
  const parts = splitList(text);
  if (extract(text).length > 256) r = refuse('unknown_asset', 'text longer than 256 bytes after extraction');
  else if (parts.length >= 2 && parts.length <= MAX_LIST) r = await answerList(parts, one);
  else {
    r = await one(text);
    // One text no asset matched: try it once as a list joined by "and", "&" or commas.
    if (r.status !== 200 && r.body.reason === 'unknown_asset') {
      const more = splitLoose(text);
      if (more.length >= 2 && more.length <= MAX_LIST) {
        const r2 = await answerList(more, one);
        if (r2.status === 200 && r2.body.items.every((x) => x.reason === null)) r = { ...r2, internal: `${r2.internal}; whole text refused (${r.internal}), read as a list` };
      }
    }
  }
  // The asset gave no answer, but a fuller question is present: try once more on that.
  const qq = typeof q.question === 'string' ? q.question.trim() : '';
  if (r.status !== 200 && field !== 'question' && qq && qq !== text) {
    let r2;
    try { r2 = await tryText(qq, nowMs); } catch { r2 = null; }
    if (r2 && r2.status === 200) return { ...r2, internal: `${r2.internal}; asset text refused (${r.internal}), answered from question` };
  }
  return r;
}

// Call once at start up so the first request does not wait for the lists.
export async function warm() {
  await Promise.allSettled([warmMarkets(), warmTokens(), warmAsxList()]);
  // The SEC's bulk cover page share counts, so most company answers need no read of the company's own filing.
  if (!process.env.BACKCAST_NO_SHARE_BOOK) warmBook();
  // Every country's stock market figures in one read, in the background.
  warmMarketData().catch(() => {});
  // The common companies are read in the background, a few at a time, so their first question is fast.
  // Their filings are kept for 12 hours, so the read is repeated just after that.
  if (!process.env.BACKCAST_NO_COMPANY_WARM) {
    warmCompanies(WARM_COMPANIES).catch(() => {});
    setInterval(() => warmCompanies(WARM_COMPANIES).catch(() => {}), 12 * 3600000 + 120000).unref();
  }
}
const WARM_COMPANIES = ['Broadcom', 'Eli Lilly', 'Bank of America', 'Wells Fargo', 'Goldman Sachs', 'Morgan Stanley', 'AT&T', 'Verizon', 'Comcast', 'PepsiCo', 'Merck', 'AbbVie', 'UnitedHealth', 'Caterpillar', 'General Electric', 'Starbucks', 'Target', 'Lowe\'s', 'Salesforce', 'Adobe', 'Qualcomm', 'Uber', 'PayPal', 'Mastercard', 'American Express', 'Citigroup', 'Honeywell', 'Lockheed Martin', 'ConocoPhillips', 'Abbott Laboratories', 'Apple', 'Microsoft', 'NVIDIA', 'Amazon', 'Tesla', 'Walmart', 'JPMorgan Chase', 'Exxon Mobil', 'Johnson & Johnson', 'Procter & Gamble', 'Coca Cola', 'Pfizer', 'Intel', 'Netflix', 'Disney', 'Ford', 'Boeing', 'Nike', 'Visa', 'Meta Platforms', 'Alphabet', 'Berkshire Hathaway', 'Chevron', 'Home Depot', 'Costco', 'IBM', 'Oracle', 'Cisco', 'McDonalds', 'AMD'];
