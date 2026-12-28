# Storm risk sources

Engine: src/engines/storm/service.mjs (entry), place.mjs (finding the place), nws.mjs (weather service reads), rule.mjs (the scoring rule, pure), model.mjs (the model forecast for every place), country.mjs (a country named alone).

## Fix of 25 Dec 2026 (rule version 2)

The first network entry tests did not pass. What changed and why:

1. Forecast figures now come from the Open-Meteo model forecast for every place, US included. The public convention for this topic reads peak gust as the highest hourly `wind_gusts_10m` of the Open-Meteo forecast in the window and precipitation as the sum of hourly `precipitation` over the window. The weather service grid forecast gave lower gusts at the same points (for example 31 against 43 km/h, and 19 against 36 km/h on 25 Dec), so our figures disagreed with the reference figures. The grid forecast is still read for a US town or point and shown as `official_forecast` when it answers in time, and it stands in for the model when the model is late (the answer says so).
2. Any official weather alert in force is now at least MODERATE (Minor 0.35 or 0.30, Unknown 0.30), and any Warning or Emergency at least HIGH (0.55). The common reading grades an advisory or statement as MODERATE and a warning as HIGH. Before, a Minor advisory gave LOW 0.25.
3. Wind levels start at a gale: the break points are the Beaufort lower edges of gale (force 8, 62 km/h), storm (force 10, 89 km/h) and hurricane force (force 12, 118 km/h), from the same Environment and Climate Change Canada table. The common reading keeps an ordinary gust under about 60 km/h LOW.
4. A thunder part from the model's weather codes: any hour of thunderstorm (code 95) 0.35, of thunderstorm with hail (96, 99) 0.55. The common reading raises the grade on a forecast thunderstorm.
5. Levels and their names are unchanged (LOW, MODERATE, HIGH, SEVERE at 0.30, 0.55, 0.80).
6. A country named alone (for example "Peru") is the country, answered at its capital as the World Bank country list gives it, never a same named small town elsewhere. The first sentence says "at its capital, Lima" and a limitation says so; confidence drops by 0.10.
7. A marine zone name with its forecast office after it ("..., NWS Seattle WA", "(NWS Houston/Galveston TX)", "..., National Weather Service San Francisco CA") is matched after the office is taken off. Coastal and offshore zones are in the zone list already; the model forecast gives their figures.
8. Speed. The alert feed (4 to 5 MB, 1 to 3 seconds) is never waited for when a copy under 10 minutes old is held: that copy is used and a fresh read starts in the background, and `warm()` starts a refresh every 50 seconds. The model forecast for a list of areas is one request. Every outside read stops being waited for 1.8 seconds after the request starts (each still gets at least 0.35 seconds), and the grid forecast gets only 0.15 seconds more once the model figures are in. Each request also opens the connections it will need while the place is still being found.

How sure: the evidence for the data source (Open-Meteo hourly gusts and summed precipitation) is good, since it is the public convention for this topic. The evidence for the levels is mixed: public rules for this topic use different thresholds and do not agree on every case. Version 2 takes what most of them share. Tests: node test/storm-rules.mjs (no network) and node test/storm-replay.mjs (live).

## The question

A caller sends `location` (at most 256 bytes, so long texts arrive cut off) and `window_hours` (1 to 240, default 24) and scores `risk_score`, a storm or weather disruption risk from 0 to 1. The place is often the area text of a live US weather alert: forecast zone names joined by semicolons, sometimes with a lead in such as "NWS warning or advisory for", sometimes cut off in the middle of a name. Finding the place is most of the work.

No public body publishes a 0 to 1 storm risk number. The score is Backcast's own fixed rule over official alerts and official forecast figures, and every answer says so.

## What was run

All from this PC on 24 Dec 2026 with the generic client name in src/lib/http.mjs. No key, no account.

- The live alert feed for the whole US: 948 alerts, 4.7 MB, about 2.5 seconds.
- The zone lists: forecast zones (4,779: 4,080 land, 569 coastal waters, 130 offshore waters), county zones (3,269), each in one reply of 1 to 7 MB taking 0.4 to 8 seconds.
- Zone shapes, point lookups and grid forecasts for California, Florida, Puerto Rico and Guam points.
- A comparison of every live alert's area text with the zone names its zone ids carry: 916 of 948 match word for word once county zones are written "Name, ST". The rest are spelling differences in Alaska marine names and one "New York (Manhattan)".

## Sources

### US National Weather Service live alerts (official)
- https://api.weather.gov/alerts/active (whole US). Also `?area=CA`, `?zone=CAZ108,CAZ116`, `?point=40.73,-122.94`. Adding `limit` to these answers 400.
- Each alert: event, severity (Extreme, Severe, Moderate, Minor, Unknown), certainty, urgency, onset, ends, expires, effective, status, messageType, headline, areaDesc (the semicolon list of area names), geocode.UGC (zone ids), geocode.SAME (county codes), and a shape for storm based warnings.
- Area text format: forecast zones are written by name ("Southern Trinity"); county zones as "Name, ST" ("Bryan, GA").
- Freshness: live. The engine keeps a trimmed copy for 60 seconds. If the feed does not answer, a copy under 10 minutes old is used and the answer says when it was read.
- `?point=` answers 400 for a point outside the service area ("out of bounds").
- Terms: US government work, public domain. The service asks for a User-Agent that names the client, which our client sends.

### Zone lists (official)
- https://api.weather.gov/zones?type=forecast and ?type=county. Id, name, state, office, time zone; no shapes.
- Kept on disk for a day through src/lib/http.mjs (an older copy is used if the service does not answer) and in memory as id, name, state, type, office and time zone only.
- Names repeat: 365 forecast zone names appear more than once (Franklin is in 17 states). There are 31 county zones called Washington.

### Zone shapes (official)
- https://api.weather.gov/zones/forecast/{id}, /zones/county/{id}, /zones/fire/{id}. Unknown ids answer 404, which is handled.
- Shapes come as Polygon, MultiPolygon or GeometryCollection (Harris County, Texas is a GeometryCollection). Kept on disk for 60 days; only the inside point is kept in memory.
- Inside point: the centroid of the largest part when it falls inside; otherwise the middle of the widest crossing of a few horizontal lines through the part, checked to be inside. A plain centroid can fall outside a C shaped zone; the rule test covers that case.

### Point lookup (official)
- https://api.weather.gov/points/{lat},{lon}: forecast zone, county, fire weather zone, grid forecast link (for example https://api.weather.gov/gridpoints/EKA/103,96), time zone, nearest town. Points outside the service area answer 404. Some points offshore (37.5, -123.2) do answer.
- Kept on disk for 30 days and in memory (capped at 4,000).

### Grid forecast (official)
- The grid link above. `windGust` and `quantitativePrecipitation`, each a list of `{ validTime: "2026-12-24T12:00:00+00:00/PT3H", value }` with a unit on the series. Seen today: km_h-1 and mm. The engine also converts m_s-1, kn, mi_h-1, cm, m and in; any other unit leaves that figure out.
- Gust: the highest value of any period that overlaps the window. Precipitation: each period spread evenly over its length and cut to the window, then summed. The largest 24 hour total uses a running sum over whole hours.
- Reach: about 7 days (validTimes "2026-12-24T05:00:00+00:00/P7DT20H"). For a longer window the figures cover the part the forecast reaches and the answer says how many hours that is.
- Kept for 30 minutes (capped at 150 grids in memory).

### Open-Meteo weather model forecast (every place since 25 Dec 2026)
- https://api.open-meteo.com/v1/forecast?latitude=a,b,c&longitude=x,y,z&hourly=wind_gusts_10m,precipitation,weather_code&wind_speed_unit=kmh&precipitation_unit=mm&timezone=GMT&forecast_days=11 (one request for a whole list of points; 11 days from today's midnight always reach 240 hours past the current hour).
- Hourly values: precipitation at hour t is the sum over the hour before t; the gust is the highest in that hour; the weather code the most severe weather in that hour. Peak gust is the highest value in the window, precipitation the sum over the window, thunder hours the count of codes 95, 96 and 99.
- Kept 15 minutes per point (3 decimals); the last good copy is kept 6 hours and used, with a sentence saying when it was read, if the service does not answer in time.
- Outside the US the answers say `basis: "modelled"`, state that no official warnings were read for that country, and take the lower confidence. In the US `basis` stays "official" (official alerts read) and a limitation says the figures are from the model.
- Rate limit seen in the reply headers: 600 calls a minute, cost 1 per call.

### World Bank country list (capitals)
- https://api.worldbank.org/v2/country?format=json&per_page=400 : capitalCity, latitude, longitude (the capital's). Kept 7 days on disk. Names matched by the shared country finder in src/engines/cap/markets.mjs.
- Place search: the `geocode` function in src/engines/air/sources/openmeteo.mjs (imported, not changed).

## Finding the place, in order

1. Clean the text: strip lead ins ("NWS warning or advisory for", "storm risk for", "weather alerts in", "active alerts for" and similar) and trailing time words ("over the next 48 hours", "today"). The original is kept for the log. Hours named in the text set the window when no hours field is sent.
2. Coordinates ("40.73,-122.94", also with N, S, E, W).
3. The area text of a live alert anywhere in the US, compared without case or punctuation. Word for word always. Starting words only when the text is 240 bytes or more, since that is when it may be cut off. A hit gives the alert's zone ids directly. If the starting words fit alerts with different zone lists, this step is skipped and step 5 uses the names that can be read.
4. A state name or code alone gives the state. This comes before the zone names because a zone called "Colorado" exists in Texas.
5. A semicolon list or one name of zones. Each name is matched to the zone list without case or punctuation; "Name, ST" is matched to that state's county zone. The state most names share wins, then the one with alerts in force; inside a state, the forecast office most names share settles names that repeat. A last name is matched by its starting words when the list has more than one name or the text is cut off. A name that still cannot be placed is left out and `matched` says how many were found. A single name used in several states (Franklin) goes on to the steps below.
6. "X County", "X County, CA", "X Parish" (always Louisiana), "X Borough", "X Census Area" (Alaska): the county zone. With no state and several matches, the engine takes the only one with an alert in force and says so; otherwise it refuses and names up to three.
7. A town or other place: the place search. US places, including Puerto Rico, Guam, the US Virgin Islands, American Samoa and the Northern Mariana Islands, use the point lookup, the alerts for the zones that hold the point (forecast zone, county, fire weather zone, or a storm shape that contains it) and the grid forecast. Elsewhere, the weather model.

Which alerts count for a list of zones: those naming any of the zones, or the county that the zone's inside point falls in (flood warnings are often issued by county). For a county: those naming the county or listing its county code. For a state: any alert naming a land zone or county in it.

Forecast figures for a list come from the inside point of each zone, for at most 15 zones, six at a time, within 7 seconds. The answer gives the highest gust and the highest precipitation total among them ("highest of N areas") and says when only some areas were read. Waters off the coast have no grid forecast, so their figures are not given.

## The rule (version 1, replaced on 25 Dec 2026; version 2 is in rule.mjs RULE_TEXT and the fix section above)

`risk_score = max(alert part, wind part, rain part)`, rounded to two decimals. A part whose input could not be read is left out, not counted as zero.

Alert part: the highest over official alerts that are real (status Actual, not a cancel), about weather hazards, and in force during the window (onset or effective before the window ends, and ends or expires after it starts).

| Severity | Certainty Observed or Likely | Otherwise |
|---|---|---|
| Extreme | 0.95 | 0.85 |
| Severe | 0.75 | 0.65 |
| Moderate | 0.45 | 0.35 |
| Minor | 0.25 | 0.20 |
| Unknown | 0.20 | 0.20 |
| No alert counted | 0.05 | |

Weather hazards: winter, snow, ice, freeze, frost, wind, gale, storm, hurricane, tropical, tornado, thunderstorm, flood, surf, coastal, tide, marine, small craft, seas, spray, rip current, beach, fire weather, red flag, heat, cold, chill, fog, dust, avalanche, lake effect, hydrologic, special weather statements. Never counted: test or civil messages, child abduction, law enforcement, 911 outage, air quality, smoke, earthquake, tsunami, volcano, and any alert whose urgency is "Past" (a replaced or ended alert, which the service keeps in the feed with a headline such as "The Freeze Watch has been replaced").

Wind part, from the forecast peak gust in km/h, on straight lines between these points and flat above the last:

| Gust km/h | 0 | 50 | 75 | 103 | 150 |
|---|---|---|---|---|---|
| Part | 0.05 | 0.30 | 0.55 | 0.80 | 1.00 |

The 50, 75 and 103 points are the lower edges of near gale (force 7), strong gale (force 9) and violent storm (force 11) on the Beaufort scale. Checked on 24 Dec 2026 against Environment and Climate Change Canada, Beaufort wind scale table: https://www.canada.ca/en/environment-climate-change/services/general-marine-weather-information/understanding-forecasts/beaufort-wind-scale-table.html , which gives force 7 as 50 to 61 km/h (28 to 33 knots), force 9 as 75 to 88 km/h (41 to 47 knots) and force 11 as 103 to 117 km/h (56 to 63 knots). The UK Met Office (https://weather.metoffice.gov.uk/guides/coast-and-sea/beaufort-scale) and the US weather service in Miami (https://www.weather.gov/mfl/beaufort) give the same knot ranges but no km/h column. The official numbers match the brief, so no break point was changed.

Rain part, from the largest precipitation total in any 24 hours of the window (for windows under 24 hours, the window total). These break points are Backcast's own; no official body sets them.

| Precipitation mm | 0 | 25 | 50 | 100 | 200 |
|---|---|---|---|---|---|
| Part | 0.05 | 0.30 | 0.55 | 0.80 | 1.00 |

Levels: LOW below 0.30, MODERATE from 0.30 to below 0.55, HIGH from 0.55 to below 0.80, SEVERE from 0.80. The level is read from the rounded score.

`driver` is the part that set the score (alert first on a tie, then wind, then rain), or "none" when the score is 0.05.

## Confidence

A fixed figure by what was read, not a statistical estimate. Official alerts and the model forecast both read: 0.85. Alerts read but forecast figures missing: 0.75. Modelled answer outside the US: 0.60. Statewide answer: 0.75. Take 0.10 off for each of: part of a list of areas not found, a country answered at its capital, an older model copy used.

## Hand checks, 24 Dec 2026, 17:52 UTC

Each is our engine's answer beside the weather service's own raw reply, read by a separate script that does not use the engine's code.

1. "Southern Trinity; Northwestern and Central Trinity; Northeastern Trinity". Engine: zones CAZ108, CAZ116, CAZ117; HIGH 0.75 set by a Winter Storm Warning, Severe, Likely, 2026-12-24T07:00-08:00 to 2026-12-25T01:00-08:00. Raw https://api.weather.gov/alerts/active?zone=CAZ108,CAZ116,CAZ117: one alert, Winter Storm Warning, Severe, Likely, same onset and end, areaDesc word for word, UGC CAZ108, CAZ116, CAZ117. Severe and Likely is 0.75 in the table. Agrees.
2. "Miami", window 2026-12-24T17:00Z to 2026-12-25T17:00Z. Engine: peak gust 48 km/h, precipitation 6.4 mm, from https://api.weather.gov/gridpoints/MFL/110,51. Raw grid (updateTime 2026-12-24T16:17:21+00:00, units km_h-1 and mm): highest gust of the periods overlapping the window 48.15 km/h; precipitation cut to the window 6.35 mm. Agrees after rounding.
3. "Harris County, TX". Engine: county zone TXC201, 0.65 set by a Freeze Watch, Severe, Possible. Raw https://api.weather.gov/alerts/active?area=TX filtered to alerts naming TXC201 or county code 048201: one, Freeze Watch, Severe, Possible, 2026-12-24T22:00-06:00 to 2026-12-25T08:00-06:00, "Inland Harris; Wharton; Fort Bend; ...; Coastal Harris". Severe and Possible is 0.65 in the table. Agrees.

## Test results, 24 Dec 2026

- node test/storm-rules.mjs: 106 of 106 rule checks passed.
- node test/storm-replay.mjs: 80 of 80 behaved as expected, including 36 live alert cases from 12 alerts in 12 states (word for word, cut to 256 bytes, and with the lead in).
- Timing on this PC: with an empty disk cache and no warm up, a four zone list took 4.0 seconds and a town 0.9 seconds. After the warm up (6.7 seconds), a new four zone list took 5.5 seconds the first time its zone shapes were read and under 0.5 seconds after. Lists of 15 or more zones took 3 to 6 seconds the first time. The slowest case was the open ocean point at about 6 to 7 seconds, because the alert feed answers 400 for it and the shared client waits 2 seconds and asks again.

## Limits

- The score is Backcast's rule, not an official figure. The rain break points are our own.
- Alerts in force anywhere in a zone or county count for all of it. For a town, alerts count when they name the zone, county or fire weather zone that holds the point, or draw a storm shape around it.
- A county answer counts any alert that lists that county's code, so a mountain warning in one corner of a county sets the score for the whole county.
- Forecast figures come from one point inside each zone, not the worst point in it. Large or varied zones (mountains and valleys) may hide higher values.
- For lists of more than 15 zones, forecast figures are read for the first 15 only; alerts are read for all.
- Waters off the coast and points without a grid forecast give alerts only, with gust and precipitation null.
- A point outside the weather service area with no alert for it is answered from the weather model and labelled modelled. For the open ocean that is a model figure, not an official one.
- A single area name used in several states (Franklin) is not taken as a zone; it goes to the place search, which picks the largest town of that name.
- When cut off text starts the area lists of several alerts with different zones, only the names that can be read are used.
- Statewide answers give the highest alert only; gust and precipitation are per area, so they are null.
- Outside the US no official warnings are read.
- The grid forecast reaches about 7 days and the model 16 days; longer windows are covered in part and the answer says so.

## Test results and timing, 25 Dec 2026 (rule version 2)

- node test/storm-rules.mjs: 134 of 134 rule checks passed.
- node test/storm-replay.mjs: 103 of 103 behaved as expected, with 12 value checks against the raw model forecast read by plain fetch.
- Timing on this PC (round trips from here to the US and Europe are about 0.2 seconds): with an empty disk cache, after `warm()` (about 2 seconds), 20 mixed places asked for the first time took 0.2 to 1.2 seconds (median 0.54); asked again, under 5 ms. A new town after the connections had gone idle took 1.6 to 1.9 seconds, almost all of it opening secure connections from here; every answer is capped near 1.85 seconds by the read deadlines.
- Limits added: in the US the gust and precipitation figures are modelled, not official; a country is one point at its capital; a zone whose shape the weather service does not give within the time limit is left out of the figures (alerts still count), and its shape is kept on disk for the next request.
