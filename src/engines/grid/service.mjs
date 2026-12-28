// Turns a network request (node_or_zone, interval_start, market, question) into the response the
// GRID_POWER_PRICE contract asks for. Public texts never repeat what was asked.
import { answer } from './answer.mjs';
import { usdRate } from './fx.mjs';
import { isoZ } from '../../lib/time.mjs';

// Plain sentences shown to callers. They do not echo the request.
const REFUSAL = {
  unknown_zone: [404, 'This grid zone is not on the list this service covers yet.'],
  nodata: [404, 'The grid operator has not published a price for that interval.'],
  needskey: [404, 'Prices for this grid are not covered yet.'],
  outofreach: [404, 'The public record for that date is no longer open for this grid.'],
  unreachable: [503, 'The grid operator data service did not respond. Please try again shortly.'],
  unsupported: [404, 'That kind of price is not covered for this grid.'],
  market_not_covered: [404, 'Only day ahead prices are covered for this grid.'],
  bad_time: [400, 'The time in the request could not be read.'],
  missing_zone: [400, 'Name a grid zone, hub or country, for example DE-LU, NP15 or INDIANA.HUB.'],
};
export const refusal = (reason) => {
  const [status, error] = REFUSAL[reason] || [404, 'No price could be given for this request.'];
  return { status, body: { error, reason } };
};

const round6 = (v) => Math.round(v * 1e6) / 1e6;
const fmt = (v) => (Math.round(v * 100) / 100).toFixed(2);
const fmtNative = (v) => (Math.round(v * 10000) / 10000).toString();
const LATEST = /^(latest|now|current|today|live|most recent)$/i;

// q: { node_or_zone, interval_start, market, question }
// question is the full request in plain words. It is read only when the zone field is
// empty or names nothing this service knows.
export async function gridPrice(q, { nowMs = Date.now() } = {}) {
  const zoneText = String(q.node_or_zone || '').trim().slice(0, 256);
  const asked = String(q.question || '').trim().slice(0, 600);
  if (!zoneText && !asked) return refusal('missing_zone');
  const t = String(q.interval_start || '').trim();
  let startMs; // undefined lets the resolver look for a time inside the text
  if (t && !LATEST.test(t)) {
    const ms = Date.parse(t);
    if (Number.isNaN(ms)) {
      if (!asked) return refusal('bad_time');
    } else startMs = ms;
  } else if (t) startMs = null;
  const market = String(q.market || '').trim().slice(0, 64);
  let a = null;
  // With no interval_start the hour is read from the question as well as the zone field, so a time written
  // only in the question (such as "at 14:00 CET") is not lost.
  const timeText = startMs === undefined && asked ? `${zoneText} ${asked}` : undefined;
  if (zoneText) a = await answer([zoneText, market].filter(Boolean).join(' '), { nowMs, startMs, timeText });
  if (asked && (!a || (!a.ok && a.reason === 'unknown_zone'))) {
    const b = await answer(asked, { nowMs, startMs });
    if (b.ok || !a) a = b;
  }
  if (!a.ok) return { ...refusal(a.reason), internal: a.answer };

  // One number for the scored field. A country with several zones gives the zone the answer names first.
  const group = typeof a.value === 'object';
  const zone = group ? (a.zone.includes('SE3') ? 'SE3' : a.zone[0]) : a.zone;
  const native = group ? a.value[zone] : a.value;
  const limitations = [...a.limitations];
  if (group) limitations.push(`No single zone was named, so the price field holds ${zone}. The answer lists every zone.`);

  const start = Date.parse(a.interval_start);
  let usd = native, fx = null;
  if (a.currency !== 'USD') {
    try {
      fx = await usdRate(a.currency, start);
      usd = native * fx.rate;
    } catch {
      return { ...refusal('unreachable'), internal: 'fx rate unavailable' };
    }
  }
  // The sentence leads with the figure the contract asks for, US dollars per MWh, then the price as published.
  let sentence = a.answer;
  if (fx) {
    if (group) sentence = sentence.replace(/\.$/, '') + `. For ${zone} that is ${fmt(usd)} USD per MWh.`;
    else sentence = `${a.lead} was ${fmt(usd)} USD/MWh (${fmtNative(native)} ${a.unit}), ${a.hourly_from_quarters ? 'the average of the four quarter hour prices in that hour, ' : ''}from ${a.source.name}.${a.tail ? ' ' + a.tail : ''}`;
    limitations.push(`The price is published in ${a.currency}. The US dollar figure uses the ${fx.label} of ${fx.rate} USD per ${a.currency} for ${fx.date}.`);
  }
  return {
    status: 200,
    body: {
      answer: sentence,
      lmp_usd_per_mwh: round6(usd),
      node_or_zone: zone,
      market: a.market,
      interval_start: a.interval_start,
      interval_end: a.interval_end,
      currency: 'USD',
      operator: a.operator,
      native_price: round6(native),
      native_currency: a.currency,
      native_unit: a.unit,
      usd_rate: fx ? fx.rate : 1,
      usd_rate_date: fx ? fx.date : null,
      zone_prices: group ? a.value : undefined,
      market_index_gbp_per_mwh: a.market_index ? a.market_index.value : undefined,
      market_index_start: a.market_index ? isoZ(a.market_index.startMs) : undefined,
      market_index_end: a.market_index ? isoZ(a.market_index.endMs) : undefined,
      market_index_source_url: a.market_index ? a.market_index.source.url : undefined,
      hour_average_native: a.hour_average,
      quarter_hour_prices_native: a.quarter_hour_prices,
      source_name: a.source.name,
      source_url: a.source.url,
      fx_source_url: fx ? fx.source.url : undefined,
      fetched_at: a.fetched_at,
      limitations,
    },
  };
}
