// Zone table: aliases (plain rules, no language model), time zone for display and the source chain.
import { smard } from './sources/smard.mjs';
import { nordpool, n2ex } from './sources/nordpool.mjs';
import { eds } from './sources/eds.mjs';
import { ote } from './sources/ote.mjs';
import { awattar } from './sources/awattar.mjs';
import { energycharts } from './sources/energycharts.mjs';
import { elexon } from './sources/elexon.mjs';
import { miso } from './sources/miso.mjs';
import { caiso } from './sources/caiso.mjs';
import { nyiso, nyisoRt } from './sources/nyiso.mjs';
import { ercot } from './sources/ercot.mjs';
import { aemo } from './sources/aemo.mjs';
import { aemoMonthly } from './sources/aemo-monthly.mjs';
import { elering } from './sources/elering.mjs';
import { relaySe, relayNo } from './sources/relay.mjs';
import { omie } from './sources/omie.mjs';
import { okte } from './sources/okte.mjs';

const EU_DA = 'day ahead';
const NUM = { 2: 'two', 3: 'three', 4: 'four', 5: 'five' };
const z = (o) => o;
export const ZONES = [
  // Europe
  z({ zone: 'DE-LU', operator: 'EPEX SPOT day ahead auction', name: 'Germany and Luxembourg', aliases: ['de-lu', 'de lu', 'de_lu', 'de/lu', 'delu', 'germany/luxembourg', 'germany-luxembourg', 'germany luxembourg', 'germany and luxembourg', 'germany', 'deutschland', '50hertz', '50 hertz', '50hz', 'amprion', 'transnetbw', 'tennet germany', 'tennet de', 'de'], tz: 'Europe/Berlin', label: 'CET', market: EU_DA, chain: [smard, eds, awattar, energycharts] }),
  z({ zone: 'CZ', operator: 'OTE day ahead auction', name: 'Czechia', aliases: ['czechia', 'czech republic', 'czech', 'cz'], tz: 'Europe/Prague', label: 'CET', market: EU_DA, chain: [smard, ote, energycharts] }),
  z({ zone: 'FR', operator: 'EPEX SPOT day ahead auction', name: 'France', aliases: ['france', 'fr'], tz: 'Europe/Paris', label: 'CET', market: EU_DA, chain: [smard, nordpool, energycharts] }),
  z({ zone: 'NL', operator: 'EPEX SPOT day ahead auction', name: 'the Netherlands', aliases: ['netherlands', 'the netherlands', 'holland', 'nl'], tz: 'Europe/Amsterdam', label: 'CET', market: EU_DA, chain: [smard, nordpool, energycharts] }),
  z({ zone: 'PL', operator: 'TGE day ahead auction', name: 'Poland', aliases: ['poland', 'pl'], tz: 'Europe/Warsaw', label: 'CET', market: EU_DA, chain: [smard, nordpool, energycharts] }),
  z({ zone: 'DK1', operator: 'Nord Pool day ahead auction', name: 'West Denmark', aliases: ['dk1', 'denmark dk1', 'west denmark', 'western denmark'], tz: 'Europe/Copenhagen', label: 'CET', market: EU_DA, chain: [smard, nordpool, eds, energycharts] }),
  z({ zone: 'DK2', operator: 'Nord Pool day ahead auction', name: 'East Denmark', aliases: ['dk2', 'denmark dk2', 'east denmark', 'eastern denmark'], tz: 'Europe/Copenhagen', label: 'CET', market: EU_DA, chain: [smard, nordpool, eds, energycharts] }),
  z({ zone: 'NO2', operator: 'Nord Pool day ahead auction', name: 'South West Norway', aliases: ['no2', 'norway no2', 'south west norway', 'kristiansand'], tz: 'Europe/Oslo', label: 'CET', market: EU_DA, chain: [smard, nordpool, eds, energycharts] }),
  ...[['NO1', 'South East Norway', ['south east norway', 'oslo']], ['NO3', 'Central Norway', ['central norway', 'trondheim']], ['NO4', 'North Norway', ['north norway', 'northern norway', 'tromso']], ['NO5', 'West Norway', ['west norway', 'bergen']]].map(([c, n, a]) =>
    z({ zone: c, operator: 'Nord Pool day ahead auction', name: n, aliases: [c.toLowerCase(), 'norway ' + c.toLowerCase(), ...a], tz: 'Europe/Oslo', label: 'CET', market: EU_DA, chain: [nordpool, relayNo, energycharts] })),
  z({ zone: 'CH', operator: 'EPEX SPOT day ahead auction', name: 'Switzerland', aliases: ['switzerland', 'swiss', 'swissgrid', 'schweiz', 'suisse', 'ch'], tz: 'Europe/Zurich', label: 'CET', market: EU_DA, chain: [smard, energycharts] }),
  z({ zone: 'IT-North', operator: 'GME day ahead market', name: 'North Italy', aliases: ['it-north', 'it north', 'it_north', 'it-nord', 'it nord', 'italy north', 'north italy', 'northern italy', 'italy nord', 'italy', 'italia', 'gme'], tz: 'Europe/Rome', label: 'CET', market: EU_DA, chain: [smard, energycharts] }),
  z({ zone: 'SI', operator: 'BSP SouthPool day ahead auction', name: 'Slovenia', aliases: ['slovenia', 'slovenija', 'bsp southpool', 'si'], tz: 'Europe/Ljubljana', label: 'CET', market: EU_DA, chain: [smard, energycharts] }),
  z({ zone: 'HU', operator: 'HUPX day ahead auction', name: 'Hungary', aliases: ['hungary', 'hupx', 'magyarorszag', 'hu'], tz: 'Europe/Budapest', label: 'CET', market: EU_DA, chain: [smard, energycharts] }),
  z({ zone: 'ES', operator: 'OMIE day ahead auction', name: 'Spain', aliases: ['spain', 'españa', 'espana', 'omie spain', 'es'], tz: 'Europe/Madrid', label: 'CET', market: EU_DA, chain: [omie, energycharts] }),
  z({ zone: 'PT', operator: 'OMIE day ahead auction', name: 'Portugal', aliases: ['portugal', 'omie portugal', 'pt'], tz: 'Europe/Lisbon', label: 'WET', market: EU_DA, chain: [omie, energycharts] }),
  z({ zone: 'SK', operator: 'OKTE day ahead auction', name: 'Slovakia', aliases: ['slovakia', 'slovak republic', 'slovensko', 'okte', 'sk'], tz: 'Europe/Bratislava', label: 'CET', market: EU_DA, chain: [okte, energycharts] }),
  z({ zone: 'AT', operator: 'EPEX SPOT day ahead auction', name: 'Austria', aliases: ['austria', 'at'], tz: 'Europe/Vienna', label: 'CET', market: EU_DA, chain: [smard, nordpool, awattar, energycharts] }),
  z({ zone: 'BE', operator: 'EPEX SPOT day ahead auction', name: 'Belgium', aliases: ['belgium', 'be'], tz: 'Europe/Brussels', label: 'CET', market: EU_DA, chain: [smard, nordpool, energycharts] }),
  z({ zone: 'EE', operator: 'Nord Pool day ahead auction', name: 'Estonia', aliases: ['estonia', 'ee'], tz: 'Europe/Tallinn', label: 'EET', market: EU_DA, chain: [nordpool, elering, energycharts] }),
  z({ zone: 'LV', operator: 'Nord Pool day ahead auction', name: 'Latvia', aliases: ['latvia', 'lv'], tz: 'Europe/Riga', label: 'EET', market: EU_DA, chain: [nordpool, elering, energycharts] }),
  z({ zone: 'LT', operator: 'Nord Pool day ahead auction', name: 'Lithuania', aliases: ['lithuania', 'lt'], tz: 'Europe/Vilnius', label: 'EET', market: EU_DA, chain: [nordpool, elering, energycharts] }),
  z({ zone: 'FI', operator: 'Nord Pool day ahead auction', name: 'Finland', aliases: ['nord pool finland', 'finland', 'fi'], tz: 'Europe/Helsinki', label: 'EET', market: EU_DA, chain: [nordpool, elering, energycharts] }),
  ...['SE1', 'SE2', 'SE3', 'SE4'].map((c) => z({ zone: c, operator: 'Nord Pool day ahead auction', name: 'Sweden ' + c, aliases: [c.toLowerCase()], tz: 'Europe/Stockholm', label: 'CET', market: EU_DA, chain: c === 'SE4' ? [nordpool, smard, eds, relaySe, energycharts] : c === 'SE3' ? [nordpool, eds, relaySe, energycharts] : [nordpool, relaySe, energycharts] })),
  z({ zone: 'GB', operator: 'Elexon', name: 'Great Britain', aliases: ['great britain', 'gb', 'uk', 'united kingdom', 'britain'], tz: 'Europe/London', label: 'UK', market: 'market index', chain: [n2ex, elexon] }),
  // United States
  ...[['INDIANA.HUB', ['indiana hub']], ['ILLINOIS.HUB', ['illinois hub']], ['MICHIGAN.HUB', ['michigan hub']], ['MINN.HUB', ['minnesota hub', 'minn hub']], ['ARKANSAS.HUB', ['arkansas hub']], ['LOUISIANA.HUB', ['louisiana hub']], ['MS.HUB', ['mississippi hub']], ['TEXAS.HUB', ['miso texas hub']]].map(([n, a]) =>
    z({ zone: n, operator: 'MISO', name: 'MISO hub', aliases: [n.toLowerCase(), ...a], tz: 'Etc/GMT+5', label: 'EST', market: EU_DA, chain: [miso] })),
  ...[['MILLWD', ['millwood', 'nyiso millwood']], ['N.Y.C.', ['nyiso zone j', 'zone j', 'new york city', 'nyc']], ['CAPITL', ['capital']], ['LONGIL', ['long island']], ['WEST', ['nyiso west']], ['NORTH', ['nyiso north']], ['GENESE', ['genesee']], ['CENTRL', ['central']], ['HUD VL', ['hudson valley']], ['MHK VL', ['mohawk valley']], ['DUNWOD', ['dunwoodie']]].map(([n, a]) =>
    z({ zone: n, operator: 'NYISO', name: 'NYISO zone', aliases: [n.toLowerCase(), ...a], tz: 'America/New_York', label: null, market: EU_DA, chain: [nyiso], rt: [nyisoRt] })),
  ...[['HB_NORTH', ['ercot north hub', 'north hub']], ['HB_WEST', ['ercot west hub', 'west hub']], ['HB_HOUSTON', ['ercot houston hub']], ['HB_SOUTH', ['ercot south hub']], ['HB_PAN', ['ercot panhandle hub']], ['HB_BUSAVG', []], ['HB_HUBAVG', []], ['LZ_HOUSTON', ['ercot houston load zone']], ['LZ_NORTH', ['ercot north load zone']], ['LZ_SOUTH', ['ercot south load zone']], ['LZ_WEST', ['ercot west load zone']], ['LZ_AEN', []], ['LZ_CPS', []], ['LZ_LCRA', []], ['LZ_RAYBN', []]].map(([n, a]) =>
    z({ zone: n, operator: 'ERCOT', name: n.startsWith('LZ_') ? 'ERCOT load zone' : 'ERCOT hub', aliases: [n.toLowerCase(), ...a], tz: 'America/Chicago', label: null, market: EU_DA, chain: [ercot] })),
  z({ zone: 'NP15', operator: 'CAISO', name: 'CAISO trading hub', aliases: ['np15', 'np-15', 'np 15', 'caiso np15', 'th_np15_gen-apnd'], tz: 'America/Los_Angeles', label: null, market: EU_DA, chain: [caiso] }),
  z({ zone: 'SP15', operator: 'CAISO', name: 'CAISO trading hub', aliases: ['sp15', 'sp-15', 'sp 15', 'caiso sp15', 'th_sp15_gen-apnd'], tz: 'America/Los_Angeles', label: null, market: EU_DA, chain: [caiso] }),
  z({ zone: 'ZP26', operator: 'CAISO', name: 'CAISO trading hub', aliases: ['zp26', 'zp-26', 'zp 26', 'caiso zp26', 'th_zp26_gen-apnd'], tz: 'America/Los_Angeles', label: null, market: EU_DA, chain: [caiso] }),
  ...[['DLAP_PGAE-APND', 'PG&E load area', ['pg&e', 'pge', 'pgae', 'pacific gas and electric']], ['DLAP_SCE-APND', 'SCE load area', ['sce', 'southern california edison']], ['DLAP_SDGE-APND', 'SDG&E load area', ['sdg&e', 'sdge', 'san diego gas and electric']]].map(([n, name, a]) =>
    z({ zone: n, operator: 'CAISO', name: 'CAISO ' + name, aliases: [n.toLowerCase(), ...a], tz: 'America/Los_Angeles', label: null, market: EU_DA, chain: [caiso] })),
  // Australia
  ...[['NSW1', ['new south wales', 'nsw']], ['VIC1', ['victoria', 'vic']], ['QLD1', ['queensland', 'qld']], ['SA1', ['south australia']], ['TAS1', ['tasmania']]].map(([n, a]) =>
    z({ zone: n, operator: 'AEMO', name: 'AEMO region', aliases: [n.toLowerCase(), ...a], tz: 'Etc/GMT-10', label: 'AEST', market: 'regional dispatch price', chain: [aemo, aemoMonthly] })),
];
// Names that stand for several zones. The request named a country, so every zone is given.
export const GROUPS = [
  { name: 'Sweden', aliases: ['sweden', 'svk sweden', 'svk'], zones: ['SE1', 'SE2', 'SE3', 'SE4'] },
  { name: 'Norway', aliases: ['norway', 'statnett'], zones: ['NO1', 'NO2', 'NO3', 'NO4', 'NO5'] },
  { name: 'Denmark', aliases: ['denmark', 'energinet'], zones: ['DK1', 'DK2'] },
].map((g) => ({ ...g, note: `${g.name} has ${NUM[g.zones.length]} price zones ${g.zones[0]} to ${g.zones.at(-1)} and the request did not name one, so ${g.zones.length === 2 ? 'both' : 'all ' + NUM[g.zones.length]} are given.` }));
// Any other CAISO pricing node is passed to CAISO as written, for example BAYSHOR2_1_N001 or SLAP_PGEB-APND.
const CAISO_NODE = /^[A-Z0-9][A-Z0-9_.]*(?:-APND|_N\d{3}|_B\d{1,2}|_GN\d{3}|_LN\d{3})$/;
export const caisoNodeIn = (text) => {
  for (const tok of String(text).toUpperCase().split(/[^A-Z0-9_.\-]+/)) {
    const t = tok.replace(/[.,;:]+$/, '');
    if (t.length >= 6 && t.length <= 40 && CAISO_NODE.test(t)) return t;
  }
  return null;
};
export const byZone = (code) => ZONES.find((x) => x.zone === code)
  || (CAISO_NODE.test(code) ? { zone: code, operator: 'CAISO', name: 'CAISO pricing node', aliases: [], tz: 'America/Los_Angeles', label: null, market: EU_DA, chain: [caiso] } : undefined);
