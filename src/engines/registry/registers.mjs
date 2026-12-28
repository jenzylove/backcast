// National company registers that are official, keyless and answer a plain script:
// Norway (Bronnoysund Register Centre), France (INSEE Sirene through the state's company search),
// Finland (PRH and the Tax Administration, YTJ open data) and Czechia (ARES, the Ministry of Finance).
// Every reader returns the same plain record shape, or null when the register holds no such company.
// "active" follows the register's own status, read as "active and in good standing": a company that is deleted,
// ceased, bankrupt or being wound up is not active, and the status_text says which.
import { getJ, postJ, okOrMiss } from './net.mjs';

const day = (s) => (s ? String(s).slice(0, 10) : null);
const join = (...p) => p.filter((x) => x != null && String(x).trim() !== '').join(', ');

// ---------------- Norway ----------------
const BRREG = 'https://data.brreg.no/enhetsregisteret/api/enheter';
export const NO_URL = (nr) => `${BRREG}/${nr}`;
export const NO_PAGE = (nr) => `https://virksomhet.brreg.no/nb/oppslag/enheter/${nr}`;
function fromBrreg(e, fetchedDay) {
  const nr = e.organisasjonsnummer;
  const a = e.forretningsadresse || e.postadresse || null;
  const addr = a ? join((a.adresse || []).filter(Boolean).join(' '), [a.postnummer, a.poststed].filter(Boolean).join(' '), a.land) : null;
  let active = true, status = 'Registered in the Central Coordinating Register for Legal Entities', end = null;
  if (e.slettedato || e.respons_klasse === 'SlettetEnhet') { active = false; end = day(e.slettedato); status = `Deleted (slettet) on ${end}`; }
  else if (e.konkurs) { active = false; end = day(e.konkursdato); status = `Bankrupt (konkurs)${end ? ` since ${end}` : ''}`; }
  else if (e.underTvangsavviklingEllerTvangsopplosning) { active = false; status = 'Under compulsory dissolution (under tvangsavvikling eller tvangsoppløsning)'; }
  else if (e.underAvvikling) { active = false; end = day(e.underAvviklingDato); status = `Being wound up (under avvikling)${end ? ` since ${end}` : ''}`; }
  return {
    register: 'NO',
    registry_name: 'the Brønnøysund business register of Norway',
    legal_name: e.navn || null,
    registration_id: nr,
    active,
    status_text: status,
    end_date: end,
    jurisdiction: 'Norway',
    cc: 'NO',
    registered_address: addr,
    city: a ? [a.kommune, a.poststed].filter(Boolean).join(' ') : null,
    incorporated: day(e.stiftelsesdato) || day(e.registreringsdatoEnhetsregisteret) || null,
    incorporated_basis: e.stiftelsesdato ? 'founding date' : e.registreringsdatoEnhetsregisteret ? 'date entered in the register' : null,
    legal_form: e.organisasjonsform ? `${e.organisasjonsform.kode} (${e.organisasjonsform.beskrivelse})` : null,
    as_of: fetchedDay,
    url: NO_PAGE(nr),
    api_url: NO_URL(nr),
  };
}
export async function noById(nr, fetchedDay) {
  const j = okOrMiss(await getJ(NO_URL(nr)), 'the Norwegian register');
  return j && j.organisasjonsnummer ? fromBrreg(j, fetchedDay) : null;
}
// Main units whose name contains the words. Deleted units are not in the name search.
export async function noByName(name, fetchedDay) {
  // The register ranks exact names first; 30 rows keeps the read near one second.
  const j = okOrMiss(await getJ(`${BRREG}?navn=${encodeURIComponent(name.slice(0, 180))}&size=30`, 4500, 2500), 'the Norwegian register');
  return j ? ((j._embedded && j._embedded.enheter) || []).map((e) => fromBrreg(e, fetchedDay)) : [];
}

// ---------------- France ----------------
const FR_API = 'https://recherche-entreprises.api.gouv.fr/search';
export const FR_URL = (qq) => `${FR_API}?q=${encodeURIComponent(qq)}&per_page=25`;
export const FR_PAGE = (siren) => `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`;
function fromFr(r, fetchedDay) {
  const closed = r.etat_administratif === 'C';
  const end = day(r.date_fermeture);
  return {
    register: 'FR',
    registry_name: 'the INSEE Sirene register of France',
    legal_name: r.nom_raison_sociale || r.nom_complet || null,
    other_names: [r.nom_complet, r.sigle].filter(Boolean),
    registration_id: r.siren,
    active: r.etat_administratif === 'A' ? true : closed ? false : null,
    status_text: closed ? `Ceased (cessée)${end ? ` on ${end}` : ''}` : r.etat_administratif === 'A' ? 'Active (active)' : `Status ${r.etat_administratif}`,
    end_date: closed ? end : null,
    jurisdiction: 'France',
    cc: 'FR',
    registered_address: r.siege ? r.siege.adresse || null : null,
    city: r.siege ? r.siege.libelle_commune || null : null,
    incorporated: day(r.date_creation),
    incorporated_basis: 'creation date',
    legal_form: r.nature_juridique || null,
    as_of: day(r.date_mise_a_jour_insee) || fetchedDay,
    url: FR_PAGE(r.siren),
    api_url: FR_URL(r.siren),
  };
}
export async function frById(siren, fetchedDay) {
  const j = okOrMiss(await getJ(FR_URL(siren)), 'the French register');
  const r = j && (j.results || []).find((x) => x.siren === siren);
  return r ? fromFr(r, fetchedDay) : null;
}
export async function frByName(name, fetchedDay) {
  const j = okOrMiss(await getJ(FR_URL(name.slice(0, 180))), 'the French register');
  return j ? (j.results || []).map((r) => fromFr(r, fetchedDay)) : [];
}

// ---------------- Finland ----------------
const PRH = 'https://avoindata.prh.fi/opendata-ytj-api/v3/companies';
export const FI_URL = (id) => `${PRH}?businessId=${encodeURIComponent(id)}`;
export const FI_PAGE = (id) => `https://tietopalvelu.ytj.fi/yritys/${id}`;
const en = (descs) => ((descs || []).find((d) => d.languageCode === '3') || (descs || [])[0] || {}).description || null;
function fromPrh(c, fetchedDay) {
  const id = c.businessId?.value;
  const names = (c.names || []).filter((n) => n.type === '1');
  const cur = names.find((n) => !n.endDate) || names.slice().sort((a, b) => String(b.registrationDate).localeCompare(String(a.registrationDate)))[0] || (c.names || [])[0];
  const addr = (c.addresses || []).find((a) => a.type === 1) || (c.addresses || [])[0] || null;
  const city = addr && addr.postOffices ? (addr.postOffices[0] || {}).city : null;
  const street = addr ? [addr.co ? `c/o ${addr.co}` : '', [addr.street, addr.buildingNumber, addr.entrance, addr.apartmentNumber].filter(Boolean).join(' '), addr.postOfficeBox ? `PL ${addr.postOfficeBox}` : ''].filter(Boolean).join(' ') : '';
  const sits = (c.companySituations || []).map((s) => en(s.descriptions) || s.type).filter(Boolean);
  const trade = String(c.tradeRegisterStatus || '');
  let active = true, status = trade === '1' ? 'Registered in the Trade Register' : 'Registered in the business information system', end = null;
  if (c.endDate) { active = false; end = day(c.endDate); status = `Ceased on ${end}${trade === '4' ? ' (ceased in the Trade Register)' : trade === '2' ? ' (removed from the Trade Register)' : ''}`; }
  else if (trade === '2' || trade === '4') { active = false; status = trade === '2' ? 'Removed from the Trade Register' : 'Ceased in the Trade Register'; }
  else if (sits.some((s) => /liquidation|bankrupt|konkurs|selvitystila/i.test(s))) { active = false; status = sits.join('; '); }
  return {
    register: 'FI',
    registry_name: 'the PRH Trade Register of Finland',
    legal_name: cur ? cur.name : null,
    other_names: (c.names || []).map((n) => n.name),
    registration_id: id,
    active,
    status_text: sits.length && active ? `${status}; ${sits.join('; ')}` : status,
    end_date: end,
    jurisdiction: 'Finland',
    cc: 'FI',
    registered_address: addr ? join(street, [addr.postCode, city].filter(Boolean).join(' ')) : null,
    city,
    incorporated: day(c.registrationDate) || day(c.businessId?.registrationDate),
    incorporated_basis: 'registration date',
    legal_form: (c.companyForms || []).length ? en(c.companyForms[0].descriptions) : null,
    as_of: day(c.lastModified) || fetchedDay,
    url: FI_PAGE(id),
    api_url: FI_URL(id),
  };
}
export async function fiById(id, fetchedDay) {
  const j = okOrMiss(await getJ(FI_URL(id), 5000, 2500), 'the Finnish register');
  const c = j && (j.companies || []).find((x) => x.businessId?.value === id);
  return c ? fromPrh(c, fetchedDay) : null;
}
export async function fiByName(name, fetchedDay) {
  const j = okOrMiss(await getJ(`${PRH}?name=${encodeURIComponent(name.slice(0, 180))}`, 5000, 2500), 'the Finnish register');
  return j ? (j.companies || []).slice(0, 100).map((c) => fromPrh(c, fetchedDay)) : [];
}

// ---------------- Czechia ----------------
const ARES = 'https://ares.gov.cz/ekonomicke-subjekty-v-be/rest';
export const CZ_URL = (ico) => `${ARES}/ekonomicke-subjekty/${ico}`;
export const CZ_ROS_URL = (ico) => `${ARES}/ekonomicke-subjekty-ros/${ico}`;
export const CZ_PAGE = (ico) => `https://ares.gov.cz/ekonomicke-subjekty?ico=${ico}`;
function fromAres(e, fetchedDay) {
  const reg = e.seznamRegistraci || {};
  const ended = day(e.datumZaniku);
  const liq = /\bv likvidaci\b/i.test(e.obchodniJmeno || '');
  const insolvent = reg.stavZdrojeIr === 'AKTIVNI';
  let active = true, status = 'Active (aktivní)';
  if (ended) { active = false; status = `Dissolved (zaniklý) on ${ended}`; }
  else if (reg.stavZdrojeVr === 'ZANIKLY' && reg.stavZdrojeRes !== 'AKTIVNI') { active = false; status = 'Removed from the public register (zaniklý)'; }
  else if (liq) { active = false; status = 'In liquidation (v likvidaci)'; }
  else if (insolvent) { active = false; status = 'In insolvency proceedings (insolvenční rejstřík)'; }
  return {
    register: 'CZ',
    registry_name: 'the ARES business register of Czechia',
    legal_name: e.obchodniJmeno || null,
    registration_id: e.ico,
    active,
    status_text: status,
    end_date: ended,
    jurisdiction: 'Czechia',
    cc: 'CZ',
    registered_address: e.sidlo ? e.sidlo.textovaAdresa || null : null,
    city: e.sidlo ? e.sidlo.nazevObce || null : null,
    incorporated: day(e.datumVzniku),
    incorporated_basis: 'date of formation',
    legal_form: e.pravniForma || null,
    as_of: day(e.datumAktualizace) || fetchedDay,
    url: CZ_PAGE(e.ico),
    api_url: CZ_URL(e.ico),
  };
}
export async function czById(ico, fetchedDay) {
  const j = okOrMiss(await getJ(CZ_URL(ico)), 'the Czech register');
  if (j && j.ico) return fromAres(j, fetchedDay);
  // A dissolved company leaves the main record. The register of persons still holds its dates and status, not its name.
  const r = okOrMiss(await getJ(CZ_ROS_URL(ico)), 'the Czech register');
  const z = r && (r.zaznamy || [])[0];
  if (!z) return null;
  const ended = day(z.datumZaniku);
  const gone = z.stavSubjektu === 'ZANIKLY' || !!ended;
  return {
    register: 'CZ', registry_name: 'the ARES business register of Czechia', legal_name: null, registration_id: ico,
    active: gone ? false : null, status_text: gone ? `Dissolved (zaniklý)${ended ? ` on ${ended}` : ''}` : `Status ${z.stavSubjektu || 'not given'}`,
    end_date: ended, jurisdiction: 'Czechia', cc: 'CZ', registered_address: null, city: null,
    incorporated: day(z.datumVzniku), incorporated_basis: 'date of formation', legal_form: null,
    as_of: day(z.datumAktualizace) || fetchedDay, url: CZ_PAGE(ico), api_url: CZ_ROS_URL(ico), nameless: true,
  };
}
export async function czByName(name, fetchedDay) {
  const r = await postJ(`${ARES}/ekonomicke-subjekty/vyhledat`, { obchodniJmeno: name.slice(0, 180), pocet: 50, start: 0 });
  // Too many results is a reply, not an outage: a name that general has no exact single match worth reading.
  if (r.status === 400) return [];
  const j = okOrMiss(r, 'the Czech register');
  return j ? (j.ekonomickeSubjekty || []).map((e) => fromAres(e, fetchedDay)) : [];
}

export const NATIONAL = {
  NO: { byId: noById, byName: noByName, idKinds: ['orgnr'], label: 'the Norwegian business register' },
  FR: { byId: frById, byName: frByName, idKinds: ['siren', 'siret'], label: 'the French Sirene register' },
  FI: { byId: fiById, byName: fiByName, idKinds: ['ytunnus'], label: 'the Finnish Trade Register' },
  CZ: { byId: czById, byName: czByName, idKinds: ['ico'], label: 'the Czech business register' },
};
