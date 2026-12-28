// Jurisdictions: a country or a US state or Canadian province, written as a name, an ISO code, a demonym or a
// subdivision code such as US-CA. Country names come from the runtime's own region list, so every ISO country is known.
// -> { cc: 'NO', sub: 'US-DE' | null, label: 'Delaware, United States' } or null.

const regionName = new Intl.DisplayNames(['en'], { type: 'region' });
export const fold = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').replace(/[łŁ]/g, 'l').replace(/[đĐ]/g, 'd').replace(/ı/g, 'i')
  .toLowerCase();
const key = (s) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();

const NOT_COUNTRY = new Set(['UK', 'FX', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ', 'DG', 'EA', 'IC', 'CP', 'TA', 'AC', 'CQ', 'SU', 'YU', 'CS', 'DD', 'BU', 'TP', 'ZR', 'NT', 'AN']);
const COUNTRY = new Map(); // folded name -> ISO code
const VALID = new Set();
for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
  const code = String.fromCharCode(a, b);
  let n;
  try { n = regionName.of(code); } catch { continue; }
  if (!n || n === code || /unknown/i.test(n)) continue;
  // Reserved and grouping codes (UK, FX, EU, UN and so on) are not jurisdictions of registration.
  if (NOT_COUNTRY.has(code)) continue;
  VALID.add(code);
  if (!COUNTRY.has(key(n))) COUNTRY.set(key(n), code);
  // "Hong Kong SAR China" also as "Hong Kong" and so on.
  const short = n.replace(/\s*\(.*\)\s*$/, '').replace(/\s+SAR China$/, '');
  if (short !== n && !COUNTRY.has(key(short))) COUNTRY.set(key(short), code);
}
const ALIAS = {
  'uk': 'GB', 'u k': 'GB', 'great britain': 'GB', 'britain': 'GB', 'england': 'GB', 'england and wales': 'GB', 'scotland': 'GB', 'wales': 'GB', 'northern ireland': 'GB', 'british': 'GB', 'english': 'GB', 'scottish': 'GB',
  'usa': 'US', 'u s': 'US', 'u s a': 'US', 'america': 'US', 'united states of america': 'US', 'the united states': 'US', 'american': 'US', 'us federal': 'US',
  'czech republic': 'CZ', 'czech': 'CZ', 'holland': 'NL', 'the netherlands': 'NL', 'dutch': 'NL', 'korea': 'KR', 'south korea': 'KR', 'russia': 'RU', 'ivory coast': 'CI', 'uae': 'AE', 'emirates': 'AE',
  'norwegian': 'NO', 'norge': 'NO', 'french': 'FR', 'finnish': 'FI', 'suomi': 'FI', 'german': 'DE', 'deutschland': 'DE', 'swedish': 'SE', 'danish': 'DK', 'swiss': 'CH', 'irish': 'IE', 'canadian': 'CA', 'australian': 'AU',
  'japanese': 'JP', 'chinese': 'CN', 'indian': 'IN', 'spanish': 'ES', 'italian': 'IT', 'belgian': 'BE', 'austrian': 'AT', 'polish': 'PL', 'luxembourgish': 'LU', 'singaporean': 'SG', 'estonian': 'EE', 'nigerian': 'NG',
  'cayman': 'KY', 'cayman islands': 'KY', 'bvi': 'VG', 'british virgin islands': 'VG', 'hong kong': 'HK', 'macau': 'MO', 'taiwan': 'TW', 'turkey': 'TR', 'turkiye': 'TR', 'el': 'GR',
};
for (const [k, v] of Object.entries(ALIAS)) COUNTRY.set(k, v);
const ALPHA3 = { USA: 'US', GBR: 'GB', NOR: 'NO', FRA: 'FR', FIN: 'FI', CZE: 'CZ', DEU: 'DE', SWE: 'SE', DNK: 'DK', NLD: 'NL', BEL: 'BE', CHE: 'CH', AUT: 'AT', IRL: 'IE', ITA: 'IT', ESP: 'ES', PRT: 'PT', POL: 'PL', LUX: 'LU', CAN: 'CA', AUS: 'AU', NZL: 'NZ', JPN: 'JP', CHN: 'CN', IND: 'IN', SGP: 'SG', HKG: 'HK', EST: 'EE', NGA: 'NG', ZAF: 'ZA', BRA: 'BR', MEX: 'MX' };

const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico' };
const CA_PROV = { AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador', NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon' };
const SUBS = new Map(); // folded name -> 'US-DE'
for (const [c, n] of Object.entries(US_STATES)) SUBS.set(key(n), `US-${c}`);
for (const [c, n] of Object.entries(CA_PROV)) SUBS.set(key(n), `CA-${c}`);
// Bare names that are also countries or common words stay countries: Georgia is the country unless written "Georgia, US".
SUBS.delete('georgia');
SUBS.set('state of georgia', 'US-GA'); SUBS.set('georgia us', 'US-GA'); SUBS.set('georgia usa', 'US-GA');
SUBS.set('washington state', 'US-WA'); SUBS.set('washington dc', 'US-DC'); SUBS.set('new york state', 'US-NY');

export function countryName(cc) {
  if (cc === 'US') return 'the United States';
  if (cc === 'GB') return 'the United Kingdom';
  if (cc === 'NL') return 'the Netherlands';
  try { return regionName.of(cc) || cc; } catch { return cc; }
}
export function subName(sub) {
  const [cc, s] = String(sub).split('-');
  return cc === 'US' ? US_STATES[s] || null : cc === 'CA' ? CA_PROV[s] || null : null;
}
export function placeLabel(cc, sub) {
  const sn = sub && subName(sub);
  return sn ? `${sn}, ${countryName(cc).replace(/^the /, '')}` : countryName(cc).replace(/^the /, '');
}
const mk = (cc, sub = null) => ({ cc, sub, label: placeLabel(cc, sub) });

// One piece of text that should be a jurisdiction and nothing else.
export function parsePlace(raw) {
  let t = String(raw || '').trim().replace(/^(?:jurisdiction|country|state)\s*[:=]\s*/i, '').replace(/[.\s]+$/, '');
  if (!t) return null;
  const m = t.match(/^([A-Za-z]{2})\s*[-_ ]\s*([A-Za-z0-9]{1,3})$/);
  if (m) {
    const cc = m[1].toUpperCase(), s = m[2].toUpperCase();
    if (cc === 'US' && US_STATES[s]) return mk('US', `US-${s}`);
    if (cc === 'CA' && CA_PROV[s]) return mk('CA', `CA-${s}`);
    if (VALID.has(cc)) return mk(cc, `${cc}-${s}`);
  }
  if (/^[A-Za-z]{2}$/.test(t)) {
    const c = t.toUpperCase();
    if (c === 'UK') return mk('GB');
    if (c === 'EL') return mk('GR');
    if (VALID.has(c)) return mk(c);
    return null;
  }
  if (/^[A-Za-z]{3}$/.test(t) && ALPHA3[t.toUpperCase()]) return mk(ALPHA3[t.toUpperCase()]);
  const k = key(t).replace(/^the /, '').replace(/^state of (?!georgia)/, '').replace(/^commonwealth of /, '').replace(/^province of /, '');
  if (SUBS.has(k)) { const s = SUBS.get(k); return mk(s.slice(0, 2), s); }
  if (COUNTRY.has(k)) return mk(COUNTRY.get(k));
  // "Delaware, USA", "Oslo, Norway", "California (US)": the most specific known part.
  const parts = t.split(/\s*[,/()]\s*|\s+-\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length > 1) {
    const got = parts.map((p) => parsePlace(p)).filter(Boolean);
    const withSub = got.find((g) => g.sub);
    if (withSub) return withSub;
    if (got.length) return got[got.length - 1];
  }
  // "Norway register", "US state of Delaware": a known name inside a few extra words.
  const words = k.split(' ');
  if (words.length <= 6) {
    for (let n = Math.min(4, words.length); n >= 1; n--) {
      for (let i = 0; i + n <= words.length; i++) {
        const g = words.slice(i, i + n).join(' ');
        if (SUBS.has(g)) { const s = SUBS.get(g); return mk(s.slice(0, 2), s); }
        if (g.length > 2 && COUNTRY.has(g)) return mk(COUNTRY.get(g));
      }
    }
  }
  return null;
}

const LEGAL_CODES = new Set(['AS', 'SA', 'AG', 'SE', 'BV', 'CO', 'SL', 'IN', 'KG', 'NV', 'AB', 'OY', 'PC', 'LP']);

// A place named inside a whole question. Names anywhere; two letter codes only where they read as a place
// ("in NO", "(FR)", "jurisdiction: GB" or a code at the very end). -> every hit, in order: [{ place, start, end }].
export function findPlacesIn(text) {
  const s = String(text || '');
  const toks = [...s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'.&-]*/gu)].map((m) => ({ w: m[0].replace(/\.$/, ''), i: m.index, e: m.index + m[0].replace(/\.$/, '').length }));
  const hits = [];
  for (let i = 0; i < toks.length; i++) {
    for (let n = Math.min(4, toks.length - i); n >= 1; n--) {
      const seg = toks.slice(i, i + n);
      const phrase = seg.map((x) => x.w).join(' ');
      const k = key(phrase);
      let p = null;
      if (n === 1 && /^[A-Za-z]{2}(?:-[A-Za-z0-9]{1,3})?$/.test(seg[0].w)) {
        const w = seg[0].w;
        if (w !== w.toUpperCase()) continue;
        const before = s.slice(0, seg[0].i).trimEnd();
        const after = s.slice(seg[0].e).trimStart();
        // Codes that are also legal endings (AS, SA, AG, SE, BV, CO, SL, IN) need a clear place word before them.
        const strict = LEGAL_CODES.has(w.toUpperCase()) && !w.includes('-');
        const placeLike = strict
          ? /(?:\bin|registered in|jurisdiction\s*[:=]?|country\s*[:=]?)$/i.test(before) || (/[(]$/.test(before) && /^[)]/.test(after))
          : /(?:\bin|\bof|\bfrom|jurisdiction\s*[:=]?|country\s*[:=]?|[(,])$/i.test(before) || /^[)]/.test(after) || after === '' || /^[?.!]\s*$/.test(after);
        if (!placeLike && !w.includes('-')) continue;
        p = parsePlace(w);
      } else if (/^[A-Za-z]{3}$/.test(phrase) && phrase === phrase.toUpperCase() && ALPHA3[phrase]) {
        p = mk(ALPHA3[phrase]);
      } else if (k.length > 2) {
        if (SUBS.has(k)) { const sb = SUBS.get(k); p = mk(sb.slice(0, 2), sb); }
        else if (COUNTRY.has(k)) p = mk(COUNTRY.get(k));
      }
      if (p) {
        hits.push({ place: p, start: seg[0].i, end: seg[seg.length - 1].e });
        i += n - 1;
        break;
      }
    }
  }
  return hits;
}
