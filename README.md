# Backcast

Who falls when it breaks.

When a cloud provider goes down, Backcast forecasts when it will be fixed, from that provider's own past outages, and traces who goes down with it. Every call is dated and sealed, then checked against the record and scored. In a backtest on 87 real past outages, the restore calls scored a Brier of 0.180 against 0.216 for the base rate.

App: https://backcast-two.vercel.app

Every link in the chain rests on a record read by one of Backcast's own answer miners, asked through the Telegraph network when it answers in time and straight from the miner when it does not. Each link names the miner, the way the question went and its label: confirmed, estimate, projection or simulation.

## The loop

1. **Hit.** An outage starts in a provider's own status feed: Cloudflare, Amazon Web Services, Akamai, Vercel, Netlify, Imperva, GoDaddy, Webflow, HubSpot, Shopify and Google Workspace. Or you pick a provider yourself on Detonate and see what would fall.

2. **Chain.** Level by level, from public records:

   1. The provider, and the region when the feed names one.

   2. The listed Australian companies that stand on it, in the role the outage touches: their website, their DNS or their mail.

   3. The services those companies rely on, found in their public DNS (mail senders, help desks, investor pages, shops, careers pages, logins), and whether those services also stand on the provider that is down.

   4. The market value at stake for every company in the chain, labelled as value at stake, never as a loss.

   Every link carries the record it rests on, the miner that read it and a label: confirmed, estimate, projection or simulation.

3. **Call.** The moment a real outage appears, Backcast writes yes or no calls, each with a probability and a deadline:

   1. Restore: the provider marks the outage resolved within 1 hour, 4 hours or 24 hours. The probability comes from the same feeds' own history, and the call shows the sample it rests on.

   2. Dark: an exposed company's website or mail fails a live check while the outage is open. The probability comes from a written rule table that counts fallbacks, such as a second DNS provider.

   Each call is hashed the moment it is made and never edited, and the hashes are sealed on Ethereum Sepolia, so nobody, us included, can change a call after the fact. Sealing is switched on in the worker and runs from the first real outage on.

4. **Proof.** While the outage is open, the uptime miner makes real HTTPS checks of the exposed sites every few minutes. Restore calls settle on the provider's own resolved time. A call with missing evidence is marked could not be checked and is never scored.

5. **Scoreboard.** Every settled call gets a Brier score, shown beside a baseline that always says how often earlier calls of the same kind came true. A calibration table shows, for example, how many calls made at about 70 percent came true.

Detonate runs are labelled simulation and are never scored.

## The record so far

Backtest: the restore rule replayed 5 minutes into each of 87 past outages from the feeds (October 2019 to December 2026), each call using only outages already resolved at that moment.

| | Calls | Came true | Brier | Baseline | Skill |
| --- | --- | --- | --- | --- | --- |
| Resolved within 1 hour | 87 | 32 | 0.227 | 0.244 | 0.07 |
| Resolved within 4 hours | 87 | 53 | 0.179 | 0.246 | 0.27 |
| Resolved within 24 hours | 87 | 70 | 0.135 | 0.160 | 0.15 |
| All | 261 | 155 | 0.180 | 0.216 | 0.17 |

Lower Brier is better. Always saying 50 percent scores 0.25. Skill above 0 means the calls beat the baseline. Live calls are scored on their own, apart from the backtest, on the Scoreboard page, from the first real outage on.

## Where it runs

| Part | Where |
| --- | --- |
| App and API | https://backcast-two.vercel.app (`/api/detonate`, `/api/calls`, `/api/scoreboard`) |
| Cascade worker, always on: reads the feeds every 150 seconds; when an outage opens it makes the calls, runs the checks and seals the hashes | https://backcast-cascade-production.up.railway.app (`/calls`, `/scoreboard`, `/anchors`, `/chain`) |
| Answer miners | https://backcast-production.up.railway.app |

The worker asks the miners through Telegraph with its own key, so the live checks during an outage are paid Telegraph answers.

## Through Telegraph MCP

Any agent can ask these miners through the official Telegraph MCP server, `@telegraphprotocol/telegraph-protocol-mcp` 2.4.4. On 27 Dec 2026 a Claude Code session with that server asked the ASX price, certificate and DNS miners by name and paid each answer from an Anjoman account, and a CVE question was routed by the network on its own. Every call, result and receipt is in `docs/mcp/2026-12-27-mcp-run.json`.

To repeat it: `npm install --no-save @modelcontextprotocol/sdk @telegraphprotocol/telegraph-protocol-mcp@2.4.4`, then `node scripts/mcp-proof.mjs --dry` to connect for free, then `node --env-file=<file with TELEGRAPH_API_KEY> scripts/mcp-proof.mjs out.json` for the paid run. More in `docs/mcp/README.md`.

## The miners

21 answer miners live on the Telegraph test network (Ethereum Sepolia). A 22nd, IP location, was refused at its entry test and is not live. The Cascade loop leans on the uptime, DNS, mail, ASX price and market value miners. The rest answer anyone on the network.

| Miner | Registration | Topic | What it answers | Route |
| --- | --- | --- | --- | --- |
| `backcast-uptime` | 7407 | `SERVER_UPTIME_MONITOR_GENERAL` | Whether a website answers right now, from a real HTTPS GET | `/v1/uptime/check` |
| `backcast-dns` | 7153 | `DNS_RECORD_LOOKUP_GENERAL` | The DNS records of a type for a domain | `/v1/dns/record` |
| `backcast-mail` | 7154 | `EMAIL_SECURITY_GENERAL` | One live DNS record type for an email domain, such as SPF or MX | `/v1/mail/security` |
| `backcast-cert` | 7155 | `SSL_VERIFICATION_CERT` | Whether the TLS certificate a site serves now is valid and trusted | `/v1/cert/check` |
| `backcast-asx` | 7091 | `STOCK_PRICE_ASX_EQUITY` | The share price of a company or fund on the ASX, in Australian dollars | `/v1/asx/price` |
| `backcast-cap` | 7122 | `FINANCIAL_DATA_GENERAL` | The market value in US dollars of a listed company, a token or a whole stock market | `/v1/cap/value` |
| `backcast-registry` | 7156 | `CORPORATE_REGISTRY_LOOKUP_GENERAL` | Whether a company is active in its official register, with its legal details | `/v1/registry/company` |
| `backcast-ipgeo` | 7355 | `IP_GEOLOCATION_GENERAL` | Where an IP address is, checked against the internet registries, and whether it is anycast. Not live: refused at its entry test | `/v1/ip/locate` |
| `backcast-grid` | 7087 | `GRID_POWER_PRICE_GENERAL` | The wholesale power price for a grid zone or hub, now or any past interval | `/v1/grid/price` |
| `backcast-air` | 7092 | `AIR_QUALITY_INDEX_GENERAL` | The air quality index for a place and a time, and the official scales | `/v1/air/quality` |
| `backcast-storm` | 7123 | `STORM_ALERT_GENERAL` | The storm risk for a place over the coming hours, as a score from 0 to 1 | `/v1/storm/risk` |
| `backcast-fx` | 7131 | `FX_NOW_CAD`, `FX_NOW_EUR`, `FX_NOW_SEK`, `CURRENCY_EXCHANGE_CONVERT` | What one US dollar buys now, and conversions | `/v1/fx/rate`, `/v1/fx/convert` |
| `backcast-us` | 7132 | `STOCK_PRICE_US_EQUITY` | The share price of a US listed company or fund | `/v1/us/price` |
| `backcast-cve` | 7133 | `CVE_LOOKUP_CVSS` | The CVSS base score of a CVE from the US National Vulnerability Database | `/v1/cve/score` |
| `backcast-triage` | 7157 | `VULNERABILITY_TRIAGE_GENERAL` | Whether a team should act now on a CVE, from a fixed written rule | `/v1/cve/triage` |
| `backcast-macro` | 7134 | `MACRO_ECONOMIC_INDICATOR_GENERAL` | Unemployment, inflation, growth or debt of a country for a year, from the World Bank | `/v1/macro/indicator` |
| `backcast-weather` | 7135 | `WEATHER_FORECAST_VERIFY_GENERAL` | The high, low, rain and conditions for a place on a past day | `/v1/weather/past` |
| `backcast-temp` | 7354 | `WEATHER_CHECK_TEMPERATURE` | The air temperature in a city right now | `/v1/weather/now` |
| `backcast-filings` | 7136 | `REGULATORY_FILING_MONITOR_GENERAL` | How many SEC filings a company made in a period | `/v1/filings/count` |
| `backcast-rates` | 7137 | `LOAN_INTEREST_RATE_QUOTE_GENERAL` | A published interest rate for today or a past day | `/v1/rates/quote` |
| `backcast-crypto` | 7353 | `CRYPTO_PRICE_USD` | The price of a crypto asset in US dollars right now | `/v1/crypto/price` |
| `backcast-validator` | 7356 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | A proof of stake validator's performance, read from chain state | `/v1/validator/performance` |

## Coverage notes

Power price coverage:

1. United States: the MISO hubs, any CAISO pricing node, the eleven New York zones.

2. Europe: Germany and Luxembourg, Austria, Belgium, France, the Netherlands, Poland, Czechia, Denmark, Finland, Sweden, Norway, Estonia, Latvia, Lithuania, Great Britain.

3. Australia: all five regions.

A price published in another currency is given in US dollars at the European Central Bank rate for that day, with the published figure beside it.

ASX price coverage:

1. More than 1,800 listed companies, by share code or by name, plus exchange traded funds by code.

2. The price is the exchange's own last traded price. Public ASX prices run about 20 minutes behind while the market is open, and the answer says so.

3. Open or closed comes from the exchange's own trading calendar, including public holidays and early closes.

Air quality coverage:

1. United States: the EPA daily AQI for any county or metro area from 1980 onward, with the defining pollutant, the defining monitoring site and the number of sites reporting. Also the current observed AQI by city.

2. Singapore: the PSI by region, now and back to 2017.

3. The official scales: US AQI categories and breakpoints, the UK Daily Air Quality Index bands, the Singapore PSI bands.

4. Anywhere else: a reading from the Copernicus CAMS model, always labelled as modelled, not measured.

5. Readings given in the request: the US AQI worked out with the EPA table and formula, with the pollutant that sets it.

Market value coverage:

1. Whole stock markets: the World Bank's value of listed domestic companies for any country or region it reports, for the latest year or a named year.

2. Tokens: the live market value from a public market data service, with a second service as a cross check.

3. Companies listed in the United States: the share count on the cover of the latest SEC filing times the latest share price, every listed share class priced on its own, with both inputs and their dates shown.

4. Companies listed on the ASX: the exchange's own figure, converted at the European Central Bank rate.

5. A share class that does not trade is counted at the price of the traded class, and the answer says so and also gives the traded classes alone. A company whose US shares are only receipts for shares listed elsewhere is refused in one plain sentence.

Storm risk coverage:

1. United States: the National Weather Service alerts in force, plus the Open-Meteo weather model forecast for peak gust, total precipitation and thunderstorm hours. The place can be the area text of an alert as written, a list of zones, a county, a state, a town or coordinates.

2. Anywhere else: a weather model forecast, always labelled as modelled, with no official warnings read.

3. The score is the highest of four published tables (alert severity, peak gust, rain in 24 hours, thunderstorm hours). Any official alert in force is at least MODERATE and any warning at least HIGH. Every answer says which part set the score and shows all four. A country named alone is answered at its capital and says so.

Economy figures coverage:

1. 99 World Bank percent and rate series by name, among them unemployment, consumer price inflation, real growth of the economy, trade as a share of the economy and government debt as a share of the economy. A World Bank series code typed in the request is honoured for any percent series.

2. Any country or region the World Bank reports, for the latest year or a named year. The most asked series are held in memory for every country, so an answer does not wait for the World Bank.

3. A central bank or market rate asked here is answered by the interest rate engine.

4. A year the Bank has not published yet is answered with the latest year and says so. A year missing inside the record is refused, and the answer names the first and last year it does hold.

Past weather coverage:

1. Any place on any day from 1 January 1940, from a public weather record built on the ERA5 reanalysis.

2. The last few days, which the record has not reached yet, come from the weather model and are labelled so. Today and the days ahead are labelled as a forecast.

3. A name that several large places share is answered for the first match of the place search, and the answer names the others so the asker can add a state or country.

Currency coverage:

1. The live mid market quote for a currency against the US dollar, with the time of the quote.

2. Every quote is compared with the European Central Bank reference rate for the day. A gap above 2 percent is said in the answer. If the live quote does not answer, the reference rate is given and labelled as the daily rate.

3. A conversion uses the same quotes and shows the rate it used. Metals, tokens and retired currencies are refused.

Filing count coverage:

1. Any company that files with the SEC, by name, ticker or CIK, counted by filing date over a year, a quarter, a month, a range of dates or the last twelve months.

2. All forms, or one named form such as 10-K or 8-K. Amended forms are counted only when asked for.

3. For an agency or a topic, the number of documents the Federal Register published in the period.

4. A name that fits several filers is refused with the names it could mean, never guessed.

CVE score coverage:

1. The score is the National Vulnerability Database score for CVSS version 3.1, or version 3.0 when that is all the record holds. Where the record lists a vendor score beside the database score, the database score is the one given.

2. The record of every CVE on the CISA known exploited list, about 1,900 of them, is loaded in one read when the service starts and again every six hours. Other CVEs are read when asked.

3. Every answer also gives the vector, the severity word, whether the CVE is on the known exploited list, the FIRST EPSS probability, and one triage word from a fixed rule that is written out in the answer.

4. If the database does not answer, the last record read from it is given with the time it was read. Failing that, the score in the CVE Program record is given and labelled as not the database score.

US price coverage:

1. Shares and exchange traded funds listed on the New York Stock Exchange and Nasdaq, by ticker or by company name.

2. The price is the last regular session trade, checked against a second public quote. Extended hours prices are never given.

3. Open or closed comes from the exchange calendar, including holidays and early closes.

Interest rate coverage:

1. 54 published rates: 41 for the United States (SOFR and its averages, the federal funds rate and target range, bank prime, mortgage averages, Treasury yields, consumer loan rates, average rates on Treasury debt), 4 for the euro area, 4 for Canada, 2 for the United Kingdom, 2 for Brazil and 1 for Sweden.

2. Each is read from its publisher: the New York Fed, the Federal Reserve, the US Treasury, Freddie Mac, the European Central Bank, the Bank of England, the Bank of Canada, the Riksbank and the central bank of Brazil.

3. For a past day the answer is the figure published on or before that day, and it says which day the figure is for.

4. A rate that is not in the table is refused in one plain sentence. Nothing is converted, averaged or estimated.

## Run it

Ask the live service:

```
curl "https://backcast-production.up.railway.app/v1/grid/price?node_or_zone=CZ&interval_start=2026-08-19T16:00:00Z"
```

```
curl "https://backcast-production.up.railway.app/v1/asx/price?ticker=BHP"
```

```
curl -G "https://backcast-production.up.railway.app/v1/air/quality" --data-urlencode "question=How many monitoring sites reported for Los Angeles County, California on 2024-08-15?"
```

```
curl -G "https://backcast-production.up.railway.app/v1/cap/value" --data-urlencode "asset=Tanzania's listed domestic stock market"
```

```
curl -G "https://backcast-production.up.railway.app/v1/storm/risk" --data-urlencode "location=Buffalo, New York" --data-urlencode "window_hours=48"
```

```
curl -G "https://backcast-production.up.railway.app/v1/macro/indicator" --data-urlencode "indicator=unemployment rate" --data-urlencode "country=Nigeria" --data-urlencode "year=2023"
```

```
curl -G "https://backcast-production.up.railway.app/v1/weather/past" --data-urlencode "location=Chicago" --data-urlencode "date=2026-06-01"
```

```
curl "https://backcast-production.up.railway.app/v1/fx/rate?currency=CAD"
```

```
curl "https://backcast-production.up.railway.app/v1/fx/convert?from_currency=USD&to_currency=EUR&amount=100"
```

```
curl "https://backcast-production.up.railway.app/v1/filings/count?entity=Apple&period=2025"
```

```
curl "https://backcast-production.up.railway.app/v1/cve/score?cve_id=CVE-2021-44228"
```

```
curl "https://backcast-production.up.railway.app/v1/us/price?ticker=AAPL"
```

```
curl -G "https://backcast-production.up.railway.app/v1/rates/quote" --data-urlencode "rate=US bank prime loan rate"
```

Or run it yourself with `npm start`. No keys are needed. Every answer names the official source it was read from and the time it was read.

## Tests

`npm test` runs the offline tests in a few seconds: the ASX and US trading calendars, the storm rule, the forecast checker and the Cascade loop on fixed fixtures.

`npm run test:live` runs every engine's replay against the live public sources, one file at a time. Each replay checks the engine's figures against a second read of the same record made inside the test, never against the engine itself. Every question in the tests is our own wording.

## Rules the code follows

1. Never invent, estimate or fill in a value. No published row means a plain refusal. Where only a published model exists, the answer says the figure is modelled, not measured.
2. Every answer carries its source link.
3. Code decides every answer. No language model is involved.
4. Where an answer is worked out, such as a market value from a share count times a price or a storm risk score, the rule is fixed and published and the inputs are shown with their sources and dates.
