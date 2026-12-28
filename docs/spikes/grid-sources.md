# Grid price spike

Local test of one data engine: wholesale electricity price for any major grid zone and any past interval, from official public sources that need no key. Plain ESM, no dependencies, no build.

    node test/replay.mjs          replay set (12 cases in 16 parts, plus 8 extra zones), with cross checks

Code: src/engines/grid/resolve.mjs (alias rules, no model), src/engines/grid/answer.mjs (answer and crossCheck), src/engines/grid/registry.mjs (zones and source order), src/engines/grid/sources/*.mjs (one fetcher each, 20 second timeout, one retry, disk cache in ./cache).

Rules kept: no value is ever invented, estimated or interpolated. "Latest" means the newest interval that has already started and has a published row. A time given inside a longer interval answers for the interval that holds it, and says so in limitations.

## Time conventions, per source

| Source | What the file says | How it was handled |
|---|---|---|
| SMARD | Each point is [start of interval in UTC milliseconds, price]. | Used as is. 15 minute series first, hourly series as fallback. |
| Nord Pool | deliveryStart and deliveryEnd in UTC. The date parameter is the delivery day in central European time. | Date taken from the Oslo calendar day of the asked time, row picked by UTC start. History open for a rolling window of 62 days (measured 25 Dec 2026, see below), older dates answer 401. |
| Energi Data Service | TimeUTC is the interval start. The start and end query parameters are Danish local time (found by testing), so the query uses a wide window and the exact row is picked client side by TimeUTC. Before 2025-10-01 the data is in Elspotprices, hourly. | |
| OTE (Czechia) | Point x counts intervals in elapsed time from local midnight (x 1 starts 00:00 Prague time). | Start = local midnight in UTC + (x minus 1) times 15 minutes. Checked on both clock change days (29 Mar and 25 Oct 2026): OTE and SMARD agree on both sides of the change. |
| aWATTar | start_timestamp and end_timestamp in UTC milliseconds, hourly. | Only used as a cross check for DE-LU, compared with the average of the four quarters. |
| Elexon | startTime in UTC, half hours. Rows from N2EX have zero volume and zero price and are skipped. | This is the Market Index (traded price), not a day ahead auction. Used for Great Britain when the Nord Pool portal does not answer, and always carried in the market_index fields of a Great Britain reply. |
| MISO | Hour Ending in Eastern Standard Time, fixed UTC minus 5, no daylight saving, one file per EST day. | HE n covers (n minus 1):00 to n:00 EST, so HE 13 is 17:00 to 18:00 UTC. |
| CAISO | INTERVALSTARTTIME_GMT and INTERVALENDTIME_GMT, hour beginning. | Used as is. One call per hour, spaced 5.5 seconds apart as OASIS asks. |
| NYISO | "Time Stamp" is local Eastern time, hour beginning, no zone marker. | Converted with the New York zone rules. On the day clocks go back the stamp repeats, the second one is read as the later hour. Not tested on real data. |
| AEMO | SETTLEMENTDATE is the END of the 5 minute interval in NEM time, which is AEST, fixed UTC plus 10. | Start = stamp minus 10 hours minus 5 minutes. Intervention rows (INTERVENTION 1) are ignored. |

## Hand proofs, one per source (raw row read, then checked against the answer)

- SMARD DE-LU 2026-02-17T05:30Z: file 4169_DE_quarterhour_1771196400000.json holds [1771306200000,105.55]. 1771306200000 ms is 2026-02-17 05:30:00 UTC. The engine answers 105.55 EUR/MWh, the same.
- OTE Czechia 2026-08-19 16:00Z = 18:00 CEST = quarter 73 of the local day: point {"x":"73","y":167.25} in the 15min price line. SMARD CZ file 261_DE_quarterhour_1786917600000.json gives [1787155200000,167.25]. The engine answers 167.25 EUR/MWh, the same.
- MISO MICHIGAN.HUB 2026-10-27: file 20261027_da_exante_lmp.csv, row "MICHIGAN.HUB,Hub,LMP", column HE 13 = 30.18. HE 13 = 12:00 to 13:00 EST = 17:00 to 18:00 UTC. The engine asked for 2026-10-27T17:00Z answers 30.18 USD/MWh, the same.
- CAISO DLAP_PGAE-APND 2026-10-08 21:00Z: csv row 2026-10-08T21:00:00-00:00,2026-10-08T22:00:00-00:00,2026-10-08,15,...,DAM,LMP,LMP_PRC,...,46.43067. The engine answers 46.43067 USD/MWh, the same.
- AEMO QLD1: archive PUBLIC_DISPATCHIS_20261014.zip, inner file PUBLIC_DISPATCHIS_202610141540 holds D,DISPATCH,PRICE,5,"2026/10/14 15:40:00",1,QLD1,...,0,85.25. Stamp 15:40 AEST is the end, so the interval is 05:35 to 05:40 UTC. The engine asked for 2026-10-14T05:35Z answers 85.25 AUD/MWh, the same.
- Elexon: row {"startTime":"2026-12-24T07:30:00Z","dataProvider":"APXMIDP","settlementPeriod":16,"price":70.85,"volume":3558.85} (period 16 starts 07:30 UTC in winter). A summer row, period 42 on 2026-09-04, starts 19:30Z which is 20:30 BST, so startTime is correctly UTC.
- Nord Pool FI: {"deliveryStart":"2026-12-24T07:45:00Z","deliveryEnd":"2026-12-24T08:00:00Z","entryPerArea":{"FI":74.53}}.
- Energi Data Service DK1: {"TimeUTC":"2026-12-10T17:00:00","TimeDK":"2026-12-10T18:00:00",...,"DayAheadPriceEUR":198.570007}. SMARD and Nord Pool both give 198.57.
- aWATTar DE: {"start_timestamp":1771304400000,"end_timestamp":1771308000000,"marketprice":102.72} for the hour 05:00 to 06:00 UTC on 2026-02-17. The four SMARD quarters of that hour (87.85, 102.99, 105.55, 114.5) average to 102.7225, which rounds to the same figure, and the engine's cross check agrees.
- NYISO: not reachable here. Parser checked only on a made up sample (numbers in it are not real prices).
- ERCOT: stopped on purpose, see below.

## What each source covers and where it stops

SMARD: DE-LU, CZ, FR, NL, PL, DK1, DK2, NO2, AT, BE. Filter ids were matched to zones by comparing a whole day against Nord Pool and OTE (96 of 96 quarters equal). History from 2018. Nord Pool: Nordic and Baltic zones plus FR, NL, PL, BE, AT, about 60 days of history, no DE-LU or CZ. Energi Data Service: DK1, DK2, DE-LU, NO2, SE3, SE4, history from 2025 in 15 minutes, older hourly, rate limits hard (429 after a few calls in a row). Energy-Charts answered 503 on every try. GB: Elexon market index only. US: MISO (history back to at least 2023), CAISO (reachable, one hour per call), NYISO (unreachable here). ERCOT: needs the official free API key. AEMO: current folder covers about 2 days, archive daily zips about one year back (earliest seen 2025-12-13).

## Nord Pool data portal window, measured 25 Dec 2026 (about 14:20 UTC)

Delivery dates tried, one request each, at least 1.2 seconds apart, client name backcast/0.1 (public data client). 200 means rows came back, 401 means the portal asked for a login.

| Date | UK N2EX_DayAhead GBP | NO1 DayAhead EUR |
|---|---|---|
| 2026-12-20 | 200 | not tried |
| 2026-10-26 | 200 | 200 |
| 2026-10-25 | 200 | 200 |
| 2026-10-24 | 200 | 200 |
| 2026-10-23 | 401 | 401 |
| 2026-10-22 | 401 | 401 |
| 2026-10-18, 14, 13, 12, 11 | 401 | 401 |
| 2026-09-26, 08-26, 06-26 | 401 | 401 |
| 2025-03-21 | 401 | 401 |

Oldest open date is 2026-10-24 for both, which is 62 days before 2026-12-25. The window looks like a rolling number of days, the same for both markets. It was measured on one day only, so the code does not hard code 62: it asks the portal, and when the portal answers 401 the chain moves on (Great Britain to Elexon, a Nordic zone to its next source, or a plain refusal). Nothing tries to get around the login.

Great Britain: the N2EX day ahead auction (market N2EX_DayAhead, area UK, GBP, hourly, delivery day by central European date) is now the first source. Price for the hour that holds the asked time, so HH:30 gets the hour from HH:00. The Elexon Market Index row for the asked half hour is read beside it and returned in the market_index fields, never in the answer sentence. Outside the window Elexon alone answers, as before.

Hand checks (test/grid-replay.mjs prints them on every run): 2026-12-20T17:00Z N2EX 186.59 GBP/MWh equals the raw row; 2026-12-16T09:30Z N2EX 150.3 equals the raw row for the 09:00 hour; Elexon market index 168.44 (2026-12-20T17:00Z) and 132.96 (2026-12-16T09:30Z) equal the raw APXMIDP rows.

Nordic zones older than the window: NO1, NO3 to NO5, FI, SE1, SE2, EE, LV, LT have no other working source in this engine (Energy-Charts answers 503), so the reply is one plain sentence, "The public record for that date is no longer open for this grid." with status 404 and reason outofreach. NO2, DK1, DK2, SE3, SE4, FR, NL, PL, BE and AT already route to SMARD or Energi Data Service and answer.
