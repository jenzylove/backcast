# Company register sources

Handler: `companyStatus` (/v1/registry/company), in `src/engines/registry/`. Topic CORPORATE_REGISTRY_LOOKUP_GENERAL, scored field `active`.

All reads use the `backcast/0.1 (public data client)` client name, a 4.5 to 5 second limit, a hedged second request when the first is slow, and a 10 minute memory cache with single flight. No source needs a key or an account.

## Norway: Brønnøysund Register Centre (Enhetsregisteret)
- By number: `https://data.brreg.no/enhetsregisteret/api/enheter/{orgnr}`. A deleted unit still answers 200 with `respons_klasse: SlettetEnhet` and `slettedato`. An unknown number answers 404.
- By name: `https://data.brreg.no/enhetsregisteret/api/enheter?navn={name}&size=30` (word search, exact names rank first; deleted units are not in it). 30 rows: about 1 second; 100 rows took 1.6 seconds.
- Active: not deleted, not `konkurs`, not `underAvvikling`, not `underTvangsavviklingEllerTvangsopplosning`.
- Person page: `https://virksomhet.brreg.no/nb/oppslag/enheter/{orgnr}`.
- Checked by hand: 923609016 Equinor ASA (active), 923706038 Castle Film AS (deleted 2026-12-04), 919790369 123 Transport AS (konkurs 2026-11-23), "A. ÅDALEN AB" returns two units (934565983 in Sarpsborg, 934800826 a Swedish AB), 999999018 answers 404.

## France: INSEE Sirene through recherche-entreprises.api.gouv.fr
- `https://recherche-entreprises.api.gouv.fr/search?q={siren or name}&per_page=25`. A SIRET is read by its first nine digits.
- Active: `etat_administratif` A; C is ceased, with `date_fermeture`. Closed companies are in the default search.
- Person page: `https://annuaire-entreprises.data.gouv.fr/entreprise/{siren}`. Published limit: 7 requests a second.
- Checked by hand: 552032534 Danone (A, created 1955-01-01), 343044475 Agence CID Voyages (C, closed 2026-11-04).

## Finland: PRH and Tax Administration open data (YTJ)
- `https://avoindata.prh.fi/opendata-ytj-api/v3/companies?businessId={id}` and `?name={name}`. Slowest source: 0.5 to 2.7 seconds.
- Active: no `endDate`, `tradeRegisterStatus` not 2 (removed) or 4 (ceased), no liquidation or bankruptcy in `companySituations`. Codes read from `/v3/description?code=REK_KDI&lang=en`.
- Person page: `https://tietopalvelu.ytj.fi/yritys/{id}`.
- Checked by hand: 0112038-9 Nokia Oyj (trade status 1), 0283145-7 Peltisepänliike Reijo Annunen Oy (status 4, endDate 2026-11-30).

## Czechia: ARES (Ministry of Finance)
- By number: `https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/{ico}`. A dissolved company answers 404 there; then `.../ekonomicke-subjekty-ros/{ico}` gives `stavSubjektu: ZANIKLY` and `datumZaniku`, without the name (the name then comes from its LEI record, and the answer says so).
- By name: POST `.../ekonomicke-subjekty/vyhledat` with `{"obchodniJmeno": name, "pocet": 50}`. Only existing companies. Over 1000 hits answers 400, read as no exact match.
- Active: no `datumZaniku`, not "v likvidaci", not in the insolvency register.
- Checked by hand: 00177041 Škoda Auto a.s. (active), 08298785 Trifid Beta, s.r.o. (ZANIKLY 2026-11-01).

## Global: GLEIF LEI index
- By LEI: `https://api.gleif.org/api/v1/lei-records/{LEI}` (LEI checksum ISO 7064 mod 97 checked before any call).
- By national number: `?filter[entity.registeredAs]={n}&filter[entity.jurisdiction]={cc}`. Norwegian numbers are stored both as `923609016` and `923 609 016`; both are asked.
- By name: `?filter[entity.legalName]={name}&filter[entity.jurisdiction]={cc}&page[size]=100`. This is a word search ("Apple Inc" also returns "Golden Apple Inc"); only exact names after folding are kept. `jurisdiction=US` matches every `US-XX`. On a miss the other spelling of the legal ending is searched once ("Siemens AG" finds "Siemens Aktiengesellschaft").
- Active: `entity.status` ACTIVE or INACTIVE, never `registration.status` (ISSUED, LAPSED), which is the LEI fee.
- What else the record carries, and what it means here (read from real records on 25 Dec 2026):
  - `entity.eventGroups`: legal entity events with `type`, `status` (IN_PROGRESS, COMPLETED, WITHDRAWN_CANCELLED), `effectiveDate`, `recordedDate`. For each type only the latest recorded one counts. LIQUIDATION, BANKRUPTCY, INSOLVENCY or DISSOLUTION that is IN_PROGRESS or COMPLETED gives inactive, even when `entity.status` still says ACTIVE (CARILLION PLC 6SNZTEXLR1M5211YYB89: ACTIVE, LIQUIDATION IN_PROGRESS). A WITHDRAWN_CANCELLED event is ignored. Event types cannot be filtered in the API (400).
  - An IN_PROGRESS event's effective date can be the day the index took it in, not the real start (several UK liquidations from 2018 and 2019 all show 2024-07-29), so it is said as "as of" that date, never "since".
  - INACTIVE with a completed MERGERS_AND_ACQUISITIONS, ABSORPTION or BREAKUP event and `entity.successorEntity.lei`: "merged into" the successor, named by reading the successor's own record (the record gives only its LEI). When a dissolution with an earlier effective date is also recorded, that earlier date is given (CREDIT SUISSE GROUP AG: merger recorded 2024-11-13, dissolution effective 2023-06-12).
  - `entity.expiration` (date, reason): a date gives inactive. No live record with reason DISSOLVED or CORPORATE_ACTION was found by filter.
  - `registration.status` ANNULLED (entity status "NULL"): no status is given. DUPLICATE: the successor LEI is the real record and is read instead. MERGED and RETIRED: RETIRED records seen all carry a completed dissolution or merger and INACTIVE; no MERGED record was found.
  - A legal name that says the company is winding up ("in Liquidation", "IN LIQUIDAZIONE", "konkurssipesä") gives inactive when nothing else does.
- What the record cannot show: an insolvency that was never reported to the index. Wirecard AG (529900A8LX4KL0YUTH71, HRB 169227) has `entity.status` ACTIVE, `registration.status` LAPSED, `expiration` null, no successor and `eventGroups` []. The same is true of Air Berlin, Germania, SolarWorld, Arcandor, Royal Imtech, Takata, Lehman Brothers Holdings and International (Europe), SVB Financial Group, Sears Holdings and FTX Trading. These are answered as the record says (active) with a lapsed LEI note and confidence 0.65 when the LEI has lapsed.
- Registration authorities used to tie an LEI to a national record: RA000472 Norway, RA000189 France, RA000188 Finland, RA000163 Czechia, RA000585 Companies House.
- Checked by hand: 5493001KJTIIGC8Y1R12 Bloomberg Finance L.P. (ACTIVE, US-DE, 4348344), Tesco PLC (GB 00445790), DEJM LIMITED (INACTIVE), 236,950 GB entities in the index (214,997 ACTIVE) on 25 Dec 2026.

## United States: SEC EDGAR
- `https://data.sec.gov/submissions/CIK{10 digits}.json`. Name, state of incorporation, business address, filings.
- By name: the SEC company search already in `src/engines/cap/us.mjs` (`findUSWanted`), only for filers that trade on a US exchange, and only after the LEI index has no exact match.
- Active: the entity status of the LEI record with the same exact legal name in the state of incorporation when there is one; otherwise a 10-K, 10-Q, 8-K, 20-F, 40-F or 6-K filed in the last 400 days with no Form 15 after it. With neither, no status is given (404 status_unknown).
- Checked by hand: CIK 0001652044 Alphabet Inc. (DE, LEI 5493006MHB84DD0ZWV18 ACTIVE, Delaware file 5786925).

## Sweep of known failures, 25 Dec 2026
43 companies known to have failed, been dissolved or merged away, across Germany, the UK, Australia, the Netherlands, Switzerland, Japan, the US, Antigua and the four national registers:
- 15 answered inactive from the record (UK liquidations and dissolutions, Credit Suisse Group and Credit Suisse AG, Silicon Valley Bank, First Republic Bank, Signature Bank, FLYR AS, Talvivaara Sotkamo Oy). Five of these (Carillion, Thomas Cook Group, Interserve, Patisserie Holdings, Wilko) were active before the event rule, as their entity status is still ACTIVE.
- 12 answered active because the LEI record says ACTIVE with no event, expiration or successor (listed above). None of them has anything in the record that says otherwise.
- 2 Czech names (Sazka, a.s. and OKD, a.s.) now belong to newer companies that are active; the old OKD was renamed (Správa pohledávek OKD, a.s.).
- 14 not answered: not in the index or not found (Lehman Brothers Bankhaus, Dick Smith, Greensill, Arrium, DSB Bank, SNS Reaal, SAirGroup, Elpida, Enron, Celsius, Washington Mutual, Talvivaara Mining under its English name) or several companies of the name with different statuses (Camaïeu International, Aigle Azur). Sirene shows the live Camaïeu International (345086177) and Aigle Azur (309755387) as active (etat A): Sirene closes a company when it is struck off, not when liquidation opens.

## Not used, and why
- UK Companies House: read from the register itself, by company number, through the URI data service (`https://data.companieshouse.gov.uk/doc/company/<8 characters>.json`, no key, no login; http works too). One company per call, about 0.25 to 0.8 s each. There is no name search in this service, so a UK company asked by name is found through its LEI record (registration authority RA000585 carries the company number), and its status is then read from the register, which beats the index. A UK name with no LEI is refused with a request for the company number. Checked live on 25 Dec 2026 with the client name `backcast/0.1 (public data client)`; no block of any kind was met (no 401, 403, 429 or captcha) at about 3 calls a second over roughly 600 calls.
  - Numbers: 8 characters. Digits are padded with zeros (445790 reads as 00445790). Prefixes seen answering 200: SC (Scotland), NI (Northern Ireland), OC (LLP), SO (Scottish LLP), NC (NI LLP), SL (Scottish limited partnership), LP, RC (royal charter), R0 (Northern Ireland, older), SE (societas). Prefixes that answered 404 in the numbers tried: FC, ZC, NF, NP, IP, and gaps inside every range. A number the register never held answers HTTP 404 with a small JSON error body, and so does a gap in a range.
  - Dissolved companies are NOT a 404: the record still answers 200, with `CompanyStatus` "Dissolved" and a `DissolutionDate` (DD/MM/YYYY). Northern Irish records carry no `IncorporationDate`.
  - Dates are DD/MM/YYYY. The record has no "as of" stamp, so the day of the read is given.
  - Status words seen live in about 600 reads (a random sample of numbers, plus named companies): "Active", "Active - Proposal to Strike off", "Liquidation", "Dissolved". Not seen live in the sample (no live example found): administration, receivership, voluntary arrangement, converted or closed. Those are read from the words the register's own status list uses and are marked below as such.
  - What we say for each status (active, words in the sentence, confidence):

| CompanyStatus | Seen live | active | The sentence says | Confidence |
|---|---|---|---|---|
| Active | yes | true | is active in the UK Companies House register (company number X) | 0.95 |
| Active - Proposal to Strike off | yes (11000000) | true | the same, then "with a proposal to strike it off the register" | 0.85 |
| Dissolved | yes | false | is inactive: dissolved on D (company number X) | 0.95 |
| Liquidation | yes (Carillion, Thomas Cook, Interserve) | false | is inactive: in liquidation | 0.90 |
| In Administration, Administration Order | no | false | is inactive: in administration. A limitation says the company can still trade while an administrator sells or rescues it. | 0.80 |
| Receivership, Administrative Receiver | no | false | is inactive: in receivership | 0.80 |
| Live but Receiver Manager on at least one charge | no | true | active, with a receiver manager on at least one charge | 0.80 |
| Voluntary Arrangement | no | true | active, under a voluntary arrangement with its creditors (the company carries on under the agreement, said in a limitation) | 0.80 |
| Insolvency Proceedings | no | false | is inactive: in insolvency proceedings | 0.80 |
| Converted / Closed, Closed, Removed | no | false | is inactive: closed, with the register's word | 0.90 |
| Registered, Open | no | true | active | 0.90 |
| any other word | no | none | refused with the register's own word in the sentence: these records do not say whether that counts as active | none |

  - Liquidation means the company is being wound up and will be dissolved, so it counts as inactive, the same as a Norwegian company being wound up. Administration is a judgement call: the company can still trade, but it is out of its owners' hands and ends sold, rescued or wound up, so it is inactive here with a lower confidence and a limitation. The register can disagree with the LEI index (Carillion plc is ACTIVE in the index and Liquidation in the register); the register wins and the answer gives only the register's status.
- Switzerland Zefix public REST: answers 401 without credentials. The site's own internal endpoint answers, but that is not the published API, so it is not used.
- Singapore data.gov.sg ACRA files: the search call rejects name queries (409); the data comes as bulk files by letter. Not used.
- Poland KRS (`api-krs.ms.gov.pl`): keyless, by KRS number only; not added in this round.
- Denmark CVR, Netherlands KvK, Australia ABR, New Zealand, Ireland CRO: need a key, a login or an account.
- US state registers: no keyless official API for the states; the SEC record and the LEI index stand in.
