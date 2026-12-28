# Past weather sources

Checked live on 24 Dec 2026.

## 1. Open-Meteo historical weather API (the answer)

`https://archive-api.open-meteo.com/v1/archive?latitude={lat}&longitude={lon}&start_date={D}&end_date={D}&daily=temperature_2m_max,temperature_2m_min,temperature_2m_mean,precipitation_sum,weather_code&timezone=auto`

No key. Answers in about 0.2 to 0.5 seconds. Default model choice (ERA5 family, with the latest weather analysis for the last few days). `timezone=auto` gives the place's own local day.

- Allowed range is 1940-01-01 to the current UTC date. Outside it the reply is HTTP 400 with "out of allowed range". The engine refuses before 1940 itself.
- On 24 Dec 2026 the archive already held 23 Dec and even 24 Dec (a partial day) for London, Suva, Apia, Reykjavik and Sydney. So the lag is under a day now, not the 5 days ERA5 itself has. Days within 6 days of today are labelled `recent analysis` because they are not ERA5 yet and can be revised.
- Values for the last few days differ from the forecast API: London 23 Dec 2026 high 11.7 in the archive, 12.3 in the forecast API past days. The archive is read first.
- 1940-01-01 has `precipitation_sum: null` (first day, no accumulation). The engine gives null and says so.
- Temperatures come with one decimal; precipitation as "2.60" parses to 2.6. Given as returned.
- Hand checks (archive URL above with the first place search result):
  - London 2026-11-12: high 7.7, low 2.5, 0 mm, code 3 (matches the example sentence in the task).
  - Sydney 2025-01-15: high 28.1. Moscow 1960-02-29: high minus 3.9. Suva 1985-03-10: 26.2. Apia 2010-07-04: 27.3. Lagos 1975-06-15: 25.9. Buenos Aires 2000-01-15: 28.7. Cairo 2024-02-29: 28.8.
- Cache: 7 days for days older than 10 days, 1 hour otherwise. 8 second timeout per fetch.

## 2. Open-Meteo forecast API (recent day fallback, and forecasts)

`https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&past_days=7&forecast_days=16&daily=...&timezone=auto`

No key. `past_days` goes up to 92; the engine uses 7, or more when a missing archive day is older. Used when the archive has no high for a past day (labelled `recent analysis`), for today and the next 15 days (labelled `forecast`, said first in the answer), and to learn the time zone when coordinates are given. Cache 1 hour.

## 3. Open-Meteo place search

`https://geocoding-api.open-meteo.com/v1/search?name={name}&count=20&language=en&format=json` (cached 30 days).

With no state or country, the engine uses the search's first result, because that is the point anyone calling the same search gets. A name shared by another populated place of at least half the first one's population in another state or country is refused (Springfield, Valencia, Victoria). With a state or country, the shared `geocode()` from the air engine picks the largest exact name match in that state or country.

First result versus the shared `geocode()` (largest exact populated match), checked on 40 cities: the same for 37. Different for Victoria (first: Victoria, British Columbia; geocode: Victoria, Hong Kong), Valencia (first: Valencia, Spain; geocode: Valencia, Venezuela) and Washington (first: Washington D.C.; geocode: Washington, Pennsylvania, because the D.C. entry's name is "Washington D.C."). This is why the engine does not use `geocode()` for a bare name.

## Not covered

- Single weather stations. Every figure is for a model grid cell.
- Days before 1 Jan 1940 and more than 15 days ahead.
- Hourly values, wind, humidity and claims to compare against (the answer gives the record, not a verdict on a claim).
