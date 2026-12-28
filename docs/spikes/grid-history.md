# Grid history for the Nordic and Baltic zones

Date of these notes: 26 Dec 2026 (UTC). Everything below was read live from the real services with the client
name `backcast/0.1 (public data client)`, no key, no account, no login.

The gap: the Nord Pool data portal shows only about the last 62 days without a login. Older dates answer 401,
which is a block and is not worked around. FI, SE1, SE2, SE4, NO1, NO3, NO4, NO5, EE, LV and LT had no other
working source in this engine for older dates (Energy-Charts answers 503).

## What each zone uses now

| Zone | Chain (in order) | Source for old dates | Oldest date read |
|---|---|---|---|
| FI | Nord Pool, Elering, Energy-Charts | Elering | 31 Dec 2011 (none on 1 Jan 2011) |
| EE | Nord Pool, Elering, Energy-Charts | Elering | 2 Jun 2013 22:00 UTC (none on 1 Jun 2013) |
| LV | Nord Pool, Elering, Energy-Charts | Elering | 2 Jun 2013 22:00 UTC (none on 1 Jun 2013) |
| LT | Nord Pool, Elering, Energy-Charts | Elering | 1 Jan 2013 |
| SE1, SE2 | Nord Pool, Swedish relay, Energy-Charts | elprisetjustnu.se, relay of the ENTSO-E record | 1 Nov 2021 (404 on 1 Oct 2021) |
| SE3 | Nord Pool, Energi Data Service, Swedish relay, Energy-Charts | Energi Data Service, then the relay | 12 Mar 2024 read in EDS (not pushed further) |
| SE4 | Nord Pool, SMARD, Energi Data Service, Swedish relay, Energy-Charts | SMARD filter 258 | 5 Jan 2015 |
| NO1, NO3, NO4, NO5 | Nord Pool, Norwegian relay, Energy-Charts | hvakosterstrommen.no, relay of the ENTSO-E record. Hourly prices before 1 Oct 2025; after it, the hourly average for a time on the hour only | 1 Oct 2021 (not pushed further) |

NO1, NO3, NO4 and NO5 have no source for the 15 minute prices of delivery days from 1 Oct 2025 up to the start
of the portal window. A time on the hour in that stretch is answered with the relay's hourly average, named as an
hourly average in the answer. A quarter hour in that stretch is refused. See the Norwegian relay below.

## Sources

### Elering (Estonian system operator), open dashboard

URL form: `https://dashboard.elering.ee/api/nps/price?start=<ISO UTC>&end=<ISO UTC>`

Returns `{"success":true,"data":{"ee":[{"timestamp":<UTC seconds>,"price":<EUR/MWh>}],"fi":[...],"lv":[...],"lt":[...]}}`.
The end of the range is inclusive, so the engine asks from the start of the Tallinn day to one second before the
next one, one file per day.

After 1 Oct 2025: hourly rows until 30 Sep 2025 21:00 UTC, then 15 minute rows from 30 Sep 2025 22:00 UTC (the
start of delivery day 1 Oct 2025 in central European time). Same switch as the portal and SMARD.

### SMARD, Sweden 4

SMARD filter 258 is SE4 (the series is listed under region DE like the others). Found by testing every existing
filter id from 255 to 268 against the Nord Pool portal for SE1 to SE4 on 20 Dec 2026: only 258 matched, and only SE4,
96 of 96 quarter hours. Ids 255, 259, 260 and 262 exist but match no Swedish zone (they are other countries).
Ids 263 to 268 answer 404. Hourly index starts 29 Dec 2014.

### Energi Data Service (Energinet), SE3 and SE4

Why SE4 looked out of reach for 2026-09-10 while SE3 answered: the service allows about one call a minute from one
address. After a single call it answers `RemainingCalls: 0`, and the next call within the minute gets 429 with
`Retry-After` between 56 and 101 seconds. The old code asked a new window for every quarter hour and every zone,
spaced only 2 seconds apart, so in a Sweden question SE3 took the minute and SE4 got 429. The chain then fell to
Energy-Charts (503) and the reason shown was the portal's "out of reach".

SE4 is in the table: 2026-09-10 06:00 to 08:00 UTC, 8 rows, 15 minutes, read after waiting out the limit. The older
`Elspotprices` table has 24 hours for each of DE, DK1, DK2, NO2, SE3, SE4 on 12 Mar 2024.

Fix in `sources/eds.mjs`: one call fetches a whole Danish day for all six areas (`filter={"PriceArea":[...]}`,
`limit=0`) and is cached. The query start and end are read as Danish local time (asking 08:00 returned
`TimeUTC` 06:00), so a pair of local dates is exactly one day. While the minute after a call is not over, the service
is not asked at all and the chain moves on. Checked: SE3, SE4, DK1 and NO2 on 2026-09-10 plus three more SE4
quarter hours were all served by one successful call. A second day in the same minute was refused at once without
a call.

### Swedish relay: elprisetjustnu.se

URL form: `https://www.elprisetjustnu.se/api/v1/prices/<YYYY>/<MM-DD>_<SE1..SE4>.json`, date in Swedish local time.
Rows: `{"SEK_per_kWh", "EUR_per_kWh", "EXR", "time_start", "time_end"}`. The site says it takes the data straight
from ENTSO-E. Prices are EUR per kWh with five decimals, so EUR/MWh to the cent (`round(v * 100000) / 100`).
15 minute rows from 1 Oct 2025, hourly before. Source name in answers:
"elprisetjustnu.se, a relay of the ENTSO-E day ahead record".

### Norwegian relay: hvakosterstrommen.no

URL form: `https://www.hvakosterstrommen.no/api/v1/prices/<YYYY>/<MM-DD>_<NO1..NO5>.json`. Same row shape with NOK.
The site says it takes the prices from ENTSO-E in euro and converts to kroner itself; the engine reads only the euro
figure. Source name: "hvakosterstrommen.no, a relay of the ENTSO-E day ahead record".

Two problems found, both handled by refusing, never by repairing:

1. It is hourly on every day, also after 1 Oct 2025. On 20 Dec, 15 Nov and 25 Oct 2026 every hourly row for NO1, NO3,
   NO4, NO5 was within a cent of the average of the portal's four quarter hours (24 of 24, 24 of 24, 25 of 25 per zone).
   So those rows are averages the relay made, not published prices. Its documentation offers no 15 minute form;
   `/api/v2/` answers 404. Before 30 Sep 2025 22:00 UTC the relay's rows are the published hourly prices. After
   it, the relay answers only a time on the hour, the source is named "(hourly average)" and a note says the
   15 minute prices are not open. A second comparison in `test/grid-replay.mjs` reads four zones at five hours
   of a day the portal still serves: 20 of 20 hours, largest gap 0.005 EUR/MWh, which is rounding.
2. On the clock change of 27 Oct 2024 the files for NO1, NO3, NO4 and NO5 skip the repeated 02:00 label: rows run
   02:00+02:00, 03:00+01:00, 04:00+01:00 ... and the 25th row starts at 00:00+01:00 on the next day. Every row from
   the repeated hour on is one hour late. The NO2 file and the Swedish files for that day are labelled right. Also,
   in the right files, the 02:00+02:00 row has `time_end` 03:00+01:00 (two hours), so end times are not read.
   The engine reads only start times and uses a day file only if it holds one row for every interval from the start
   of the local day to its end. The shifted NO1 file is refused ("gaps or overlaps in its times").

## Sameness results

All counts are intervals compared and intervals equal to the cent, start and end time also equal.

Against the engine's Nord Pool portal answer, every interval of the day (all three are 15 minute days):

| Day | FI, EE, LV, LT (Elering) | SE1, SE2, SE3, SE4 (Swedish relay) | SE4 (SMARD 258) |
|---|---|---|---|
| 20 Dec 2026 | 96 of 96 each | 96 of 96 each | 96 of 96 |
| 26 Nov 2026 (test run) and 15 Nov 2026 (first probe) | 96 of 96 each | 96 of 96 each | 96 of 96 |
| 25 Oct 2026, clocks back, 100 quarters | 100 of 100 each | 100 of 100 each | 100 of 100 |

Norwegian relay on the same days: not comparable (hourly averages, see above), so not used on them.

Older days the portal no longer shows. No second keyless source exists for SE1, SE2, NO1, NO3, NO4, NO5, FI, EE,
LV or LT, so each relay was checked in the zone it shares with SMARD, by hour:

| Day | Norwegian relay NO2 vs SMARD NO2 | Swedish relay SE4 vs SMARD SE4 |
|---|---|---|
| 12 Mar 2024 | 24 of 24 | 24 of 24 |
| 27 Oct 2024, clocks back | 25 of 25 | 25 of 25 |
| 30 Mar 2025, clocks forward | 23 of 23 | 23 of 23 |
| 10 Jun 2025 | 24 of 24 | 24 of 24 |
| 30 Sep 2025 (first probe only) | 24 of 24 | 24 of 24 |
| 1 Oct 2025, first 15 minute day | not used (hourly) | 96 of 96 quarter hours |

For Elering on 1 Oct 2025 there is no second keyless source to compare with. What was checked: the file switches from
hourly to 15 minute rows at 30 Sep 2025 22:00 UTC, and engine answers for FI at 1 Oct 2025 10:15 UTC equal the raw
Elering row (100.62 EUR/MWh). The Elering record on clock change days was checked only through the 25 Oct 2026 day
above (100 of 100) and by row counts: 25 rows on 27 Oct 2024, 23 rows on 30 Mar 2025 for each of FI, EE, LV, LT.

An EDS cross check of the relays (SE3 relay vs EDS SE3) was started but not finished: EDS answered 429 because the
minute's call had already been used on this address.

## Blocks met, recorded and not worked around

- Nord Pool data portal, dates older than about 62 days: 401 (already known).
- Energi Data Service: 429 when more than about one call a minute is made. Not a block on the data, a rate limit; the
  engine now stays inside it and moves on when the minute is used.
- Energy-Charts: 503 "No server is available to handle this request" for NO1 and SE1 on 12 Mar 2024 (same as before).
- No login pages, captchas or bot walls were met at Elering, SMARD, either relay, Statnett or Svenska kraftnät.

## Official sources looked at and not usable

- Statnett `https://driftsdata.statnett.no/restapi`: physical flows, production, reserves, reservoir, frequency, a live
  flow map image with prices drawn in, and `Systemprice/` (returned `{}`). No day ahead zone price history.
- Svenska kraftnät Mimer `https://mimer.svk.se/`: settlement, balancing (FCR, aFRR, mFRR), consumption and production
  statistics. No day ahead zone price.
- Nord Pool's own public pages: the data portal is the public page, blocked for older dates as above.
- ENTSO-E's own API needs a token, so it is not used.

## Test

`node test/grid-history.mjs`, live, 88 checks: the eleven zones at 2026-09-10 08:00, 2025-06-10 14:00 and
2024-03-12 19:00 UTC against the raw source row; the sameness tables above through the engine's own source functions
(the 25 Oct 2026 day is skipped with a printed line once the portal stops showing it); the shifted NO1 file refused;
15 minute answers after 1 Oct 2025; refusals for EE 2012-06-01 and a quarter hour of NO4 on 2025-11-20; Sweden as a whole at two old dates.
