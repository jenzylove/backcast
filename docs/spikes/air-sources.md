# Air quality sources

Engine: src/engines/air/service.mjs (entry), parse.mjs (rule based question reader, no model), bands.mjs (official band tables), sources/*.mjs (one reader per source). Test: node test/air-replay.mjs

Rule: the official measured record where one is reachable, and the answer says so. The model only where no official record is read, and the answer says "modelled, not measured". Nothing is estimated, averaged across sources or filled in. No published value means a plain refusal.

## Order of sources

| Question | First source | Then |
|---|---|---|
| Band or category question | bands.mjs tables | none |
| US county named, past date | EPA AirData county file | refusal |
| US city, past date | EPA AirData metro (CBSA) file, plus the county from the place search | AirNow daily maximum, then the model |
| US city, now | AirNow latest hourly observation | the model |
| US city, past hour | the model (the official files read here are daily) | |
| Singapore | NEA PSI via data.gov.sg | refusal |
| Anywhere else | Open-Meteo CAMS model | refusal |

## Sources

### US EPA AirData daily AQI (official, validated)
- Page: https://aqs.epa.gov/aqsweb/airdata/download_files.html . Files daily_aqi_by_county_YYYY.zip and daily_aqi_by_cbsa_YYYY.zip, 1980 onward, plus aqs_sites.zip for site names.
- County columns: State Name, county Name, State Code, County Code, Date, AQI, Category, Defining Parameter, Defining Site, Number of Sites Reporting. Metro columns: CBSA, CBSA Code, Date, AQI, Category, Defining Parameter, Defining Site, Number of Sites Reporting.
- Freshness: EPA updates the files twice a year (June and December). On 2026-12-24 every file says "As of 2026-06-25". The 2026 file is full for January to March, partial for April and May, and holds 15 rows for 1 June. Dates after that are not in it.
- Time: Date is the local calendar day. The daily AQI is the highest pollutant index of the day across the area's monitors.
- Reading: a year zip (about 0.4 to 1.6 MB) is fetched once and cached on disk, inflated once and kept in memory, and only the lines holding the quoted date are split.
- Ran from this PC: yes.

### US EPA AirNow reporting area file (official, preliminary)
- Latest: https://files.airnowtech.org/airnow/today/reportingarea.dat . Last file of each day: https://files.airnowtech.org/airnow/YYYY/YYYYMMDD/reportingarea.dat (checked back to 2015).
- Layout from the AirNow fact sheet https://docs.airnowapi.org/docs/ReportingAreaFactSheet.pdf : issue date, valid date, valid time, time zone, record sequence, data type (F forecast, Y yesterday's observed maximum AQI, O hourly observation), primary, reporting area, state, latitude, longitude, pollutant, AQI, category, action day, discussion, source.
- Time: valid time is local and marks the end of the hour measured (8:00 covers 7:00 to 7:59). Y rows carry yesterday's local date.
- Freshness: rewritten at :10, :25 and :40 past each hour. Data are preliminary and not validated by EPA.
- Gaps: some areas carry forecasts only and no observations (Houston on 2026-12-24), so the engine falls back to the model for them and says why. The file gives AQI per pollutant, not raw concentrations.
- Past daily maximum for day D is read from the Y rows of the file in the D+1 folder.
- Ran from this PC: yes.

### Singapore NEA PSI via data.gov.sg (official)
- https://api-open.data.gov.sg/v2/real-time/api/psi , with ?date=YYYY-MM-DD for one Singapore day (24 hourly items).
- Readings by region (north, south, east, west, central, and "national" in older records): 24 hour PSI, 24 hour PM2.5 and PM10, 8 hour ozone and carbon monoxide, 1 hour nitrogen dioxide, 24 hour sulphur dioxide, and sub indices.
- Time: timestamps carry +08:00. The 24 hour PSI at an hour covers the 24 hours ending then.
- Record: 2017 onward. 2016 and earlier answer "Data not found". Real gaps exist: 2019-09-21 answers "Data not found", and 2019-09-20 stops at 07:00.
- Ran from this PC: yes.

### Open-Meteo air quality (CAMS model, not measured)
- https://air-quality-api.open-meteo.com/v1/air-quality with us_aqi, european_aqi, pm2_5, pm10, ozone, nitrogen_dioxide, sulphur_dioxide, carbon_monoxide. Place search: https://geocoding-api.open-meteo.com/v1/search
- Time: asked in GMT and matched by UTC hour. The US AQI value at an hour already uses the 24 hour particle average.
- Range: the API accepts dates from 2013-01-01. The global grid returned empty values before about August 2022 in tests (Delhi 2022-07-01 empty, 2022-08-10 filled); Europe has values back to 2013. Empty values give a refusal.
- Gas and particle values are in micrograms per cubic metre.
- Ran from this PC: yes.

### Band tables (bands.mjs)
- US AQI categories: https://www.airnow.gov/aqi/aqi-basics/
- US AQI breakpoints: EPA Technical Assistance Document, May 2026, Table 6, https://document.airnow.gov/technical-assistance-document-for-the-reporting-of-daily-air-quailty.pdf (PM2.5 uses the 2024 values: Good up to 9.0).
- UK DAQI: https://uk-air.defra.gov.uk/air-pollution/daqi?view=more-info
- Singapore PSI and 1 hour PM2.5 bands: https://www.haze.gov.sg/resources/health-advisory (NEA shows 0 to 100 as one "Good-Moderate" band).
- Left out: European AQI (the EEA index page answered 503 and the topic page 404) and India NAQI (the CPCB page did not load the table). The engine refuses these band questions rather than quote numbers from memory.

## Not done
- Germany UBA, Netherlands Luchtmeetnet, UK Defra live readings. Those places are answered by the model and labelled so.
- Past single hours in the US from an official file (AirNow HourlyAQObs files exist but are not read yet).

## Review notes, 24 Dec 2026

Changes made after the first replay, each covered by a row in test/air-replay.mjs (46 of 46):

- The question can arrive as question, query or prompt. Separate location and date fields win over the question, but if they lead to a refusal the question is read once more on its own.
- A location field that names a county ("Harris County, TX") is read as a county.
- "St. Louis", "Ft. Worth" and "Mt. Vernon" are read as place names. EPA writes "Saint Louis" for the county, so both spellings match.
- "yesterday" and "3 days ago" are counted on the place's own calendar, not in UTC.
- When the UTC date differs from the local date, the answer gives both dates.
- Every answer carries a one sentence verdict and a confidence figure. The confidence is a fixed figure by kind of source (official table 0.98, validated official record 0.95, preliminary official reading 0.85, modelled value 0.6). It is a stated rule, not a statistical estimate.
- Band table answers are marked basis "reference", not "measured".
- After start up the service fetches the EPA site list, this year's and last year's county and metro files and the current AirNow file, so the first request does not wait for them. The site list stays in memory.

Hand checks against the raw official lines:

- EPA AirData, daily_aqi_by_county_2024.zip: "California","Los Angeles","06","037","2024-08-15",159,"Unhealthy","Ozone","06-037-0016",14. The engine gives 159, Unhealthy, ozone, 14 sites.
- AirNow, airnow/2026/20261002/reportingarea.dat: Phoenix AZ for 1 Oct 2026, ozone 93 Moderate (primary), PM2.5 35, PM10 33. The engine gives the same three figures.
- EPA breakpoint table: read from the PDF itself (EPA-403/B-26-003, May 2026, Table 6). Every figure in bands.mjs matches.

## What the first entry test showed, and what changed (24 Dec 2026)

The network's entry test was refused with 1 of 5. Two of our answers were for the wrong place. Our own private log showed why: loose words such as a time zone or a question word were read as a place, and readings given inside a request were looked up instead of used.

What changed:

- Time zone words, source names, units and question words are never read as a place. A text in small letters is accepted only when the place found carries the same name, and it is never cut down to its first word.
- A name that does not follow "in" or "for" is still found, for example a date and then the place before a colon.
- When a request gives pollutant concentrations, the US AQI is worked out from them with the EPA breakpoint table and formula: the concentration is cut to the decimals EPA names, the index of each pollutant is computed, and the overall AQI is the highest. Such answers are marked basis "calculated" with a confidence of 0.95. In the top category the table has no upper limit, so only the category is given. A value the table defines no index for is refused.
- A past day answered from the model now leads with the daily maximum of the hourly US AQI and the hour it fell in, in UTC and local time, then the mean and the low. A question that asks for the mean or the low gets that first. A date asked "in UTC" is counted as the UTC day; otherwise the place's own day is used, and the UTC day peak is added when it differs.
- A question that names Open-Meteo is answered from the model, also for a place in the United States.

Hand checks:

- Formula: ozone 45 ppb on the 8 hour average is 0.045 ppm, row 0.000 to 0.054, index 50 / 0.054 x 0.045 = 41.7, so 42. PM2.5 5.7 on the 24 hour average, row 0.0 to 9.0, index 50 / 9.0 x 5.7 = 31.7, so 32. Overall 42, Good, set by ozone. The engine gives the same.
- Formula: PM10 160, row 155 to 254, index 49 / 99 x 5 + 101 = 103.5, so 103. Nitrogen dioxide 120 ppb, row 101 to 360, index 49 / 259 x 19 + 101 = 104.6, so 105. The engine gives 103 and 105.
- Model day: the raw Open-Meteo reply for one past London day (UTC day) was compared with the engine on the highest hourly US AQI, its hour, the lowest and the mean. All four matched.

Test: `node test/air-replay.mjs` now runs 63 request shapes, and 63 of 63 behave as expected.
