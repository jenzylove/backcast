# Macro indicator sources

Checked live on 24 Dec 2026 with our client name (`backcast/0.1 (public data client)`).

## The question

The network sends `indicator` (enum, only "unemployment rate"), `country` (free text) and an optional `year`. It scores `rate_pct` in percent. The judge's reference is the World Bank series SL.UEM.TOTL.ZS (modelled ILO estimate) for that country and year.

## Source: World Bank API v2 (no key)

- Series read: `https://api.worldbank.org/v2/country/{ISO3}/indicator/{SERIES}?format=json&per_page=200` (every year of one country in one request, about 66 rows). Series: SL.UEM.TOTL.ZS (unemployment), FP.CPI.TOTL.ZG (CPI inflation), NY.GDP.MKTP.KD.ZG (GDP growth), GC.DOD.TOTL.GD.ZS (central government debt, percent of GDP).
- Picking a year or the latest year from that one read gives the same numbers as the Bank's `&date=YEAR` and `&mrnev=1` forms. The test compares them for 15 cases.
- Fresh: `lastupdated` 16 Dec 2026, latest year 2025 for most countries. Values have three decimals for countries (3.074) and many decimals for groups (5.58820121561114). We pass the number through unchanged.
- Answers in 0.2 to 0.9 seconds. Cached in memory and on disk for one day. Each fetch times out at 8 seconds and the whole read at 9.5 seconds.
- An invalid code gives HTTP 200 with a `message` block. A year with no value gives a row with `value: null`. Both are treated as no value.
- Country names and codes come from the shared list in `src/engines/cap/markets.mjs` (the Bank's own country list, 296 entries including groups, with aliases and rule built demonyms). Its matching worked as is here. A phrase that points at two places (Congo) is refused. ISO codes in lower case are accepted for the `country` field by this engine.
- Source link for a person: `https://data.worldbank.org/indicator/{SERIES}?locations={ISO3}`.

## Not covered

Indicators other than the four above (population, GDP level, interest rates). Years the Bank has no value for (unemployment starts in 1991). Places with no central government debt record (Japan, Nigeria). Quarterly or monthly figures. National statistics office figures, which can differ from the modelled ILO estimate.
