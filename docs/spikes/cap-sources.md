# Market value sources

Checked live on 24 Dec 2026, between about 14:00 and 18:00 UTC, from the build machine with our client name (`backcast/0.1 (public data client)`).

## The question

A data network sends one field, `asset` ("Company, token or market"), and scores `market_cap_usd`, the market capitalisation in US dollars. It also reads `asset`, `volume_24h_usd`, `metrics`, `as_of`, `verdict`, `answer` and `confidence`. Assets are companies, coins and whole stock markets by country. One real asset text from a public round: `Tanzania's listed domestic stock market`.

## What was run

- Each source below was called by hand with our client name and the replies read field by field.
- `test/cap-replay.mjs` calls the engine directly against the live sources: 61 cases (markets, coins, US companies, ASX companies, question only texts, and texts that must be refused). Last run: 61 of 61 behaved as expected, average 0.66 seconds a case, slowest 4.88 seconds (Apple on a cold start), a repeat request for Apple 323 ms.

## 1. Whole stock market of a country: World Bank

`https://api.worldbank.org/v2/country/{ISO3}/indicator/CM.MKT.LCAP.CD?format=json&mrnev=1` (latest year with a value), or `&date=2022` for a year that was asked.

- Publishes "Market capitalization of listed domestic companies (current US$)", one value a year (a year end figure).
- Fresh: the feed's `lastupdated` was 16 Dec 2026, latest year 2025 for most countries. Some Bank groups stop earlier (European Union: 2018).
- No key, no sign up. Answers in 0.2 to 1.3 seconds. Once in the run a single request stalled past 6 seconds while the next one answered in 0.26 seconds, so the engine makes one second try (4 seconds each).
- Two more Bank indicators are read for `metrics` when they exist for the same year: `CM.MKT.LCAP.GD.ZS` (percent of GDP) and `CM.MKT.LDOM.NO` (number of listed domestic companies). They wait at most 1.5 seconds after the main figure and are dropped if late.
- Country list: `https://api.worldbank.org/v2/country?format=json&per_page=400` (296 entries, Bank groups carry the region "Aggregates"). Cached on disk for 7 days.
- No value at all for Afghanistan, Cuba, North Korea, Somalia (checked). The engine refuses these with a plain sentence.
- An unknown code gives HTTP 200 with a `message` block. The engine treats that as no value.

Names: the Bank's own names, the part before a comma ("Korea, Rep." gives "Korea"), a short table of other names people use (America, UK, South Korea, Vietnam, Turkey, Ivory Coast, eurozone, global and so on) and demonyms. Demonyms come from a rule (Tanzania gives Tanzanian, Japan gives Japanese) plus a table for the irregular ones (Dutch, Swiss, Filipino). These tables are language only. They hold no figure. A rule built word never beats a real name, so "Nigerian" is Nigeria, not Niger. A phrase that points at two places (for example "Congo") is dropped. ISO codes count only when typed in capitals next to market words ("GHA stock market", "US stock market").

Named exchanges: when the text names an exchange and a country can be read from it by the rules above ("Nigerian Exchange", "Australian Securities Exchange"), the country figure is given and the answer says plainly that it is the World Bank figure for all listed domestic companies in that country, not a figure from the exchange. When no country can be read ("Dar es Salaam Stock Exchange", "Johannesburg Stock Exchange") the engine refuses and asks for the country. There is no table of exchange names. NYSE, Nasdaq and the New York Stock Exchange as a market are always refused.

## 2. Whole crypto market: CoinPaprika global

`https://api.coinpaprika.com/v1/global`

Fields used: `market_cap_usd`, `volume_24h_usd`, `bitcoin_dominance_percentage`, `market_cap_change_24h`, `cryptocurrencies_number`, `last_updated` (Unix seconds). Answers in about 0.5 seconds. Used for "the crypto market", "total cryptocurrency market cap" and similar texts with no coin named.

## 3. Coins and tokens: CoinPaprika, with a cross check

`https://api.coinpaprika.com/v1/tickers/{id}`

- Fields used: `name`, `symbol`, `rank`, `total_supply`, `max_supply`, `last_updated`, `quotes.USD.market_cap`, `quotes.USD.volume_24h`, `quotes.USD.price`, `quotes.USD.percent_change_24h`. No circulating supply field came back for Bitcoin, so none is reported.
- Updated about every 5 minutes. Answers in 0.2 to 0.9 seconds.
- Coin list: `https://api.coinpaprika.com/v1/coins` is 7.7 MB with 63,151 entries and took 8.5 seconds. It is loaded at start up, cached on disk for a day, and trimmed in memory to the 12,033 active ranked coins with four fields each.
- If the list is not loaded, `https://api.coinpaprika.com/v1/search/?q=...&c=currencies` (trailing slash, the address without it answers 301) is used for that one request.
- Tickers collide (10 coins use BTC, 8 use SOL). The engine picks the active coin with the best rank, names it, and says in the limits how many coins share the ticker.

Second public source, cross check only: `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&symbols={sym}`. It answered 200 but took about 9 seconds. It is asked at the same time as the first source and gets 1.5 seconds more after the first source answers. After three misses in a row it is left alone for 5 minutes. The match must be on the same coin name. It is never averaged. In the test run it answered in time for Bitcoin, Ethereum, Solana, Tether and Dogecoin (all within 0.1 percent) and missed for the rest.

## 4. Companies on the ASX: the exchange's published value

`https://asx.api.markitdigital.com/asx-research/1.0/companies/{CODE}/header`

The header carries `marketCap`, in Australian dollars (BHP: 293,916,585,122 at a last price of 58.66, which is about 5.01 billion shares, in line with BHP's share count). That is a published figure. The engine reuses the ASX share price engine (`getList`, `getQuote`, `asxPrice`, the name matching in `resolve.mjs` and the time of the price from the exchange calendar) and converts with `usdRate` from `src/engines/grid/fx.mjs` (European Central Bank reference rate through frankfurter.dev). The Australian dollar figure, the rate and the rate's date are in `metrics` and in the answer. Volume on the header is a share count, not US dollars, so `volume_24h_usd` is null.

## 5. Companies listed in the US: SEC share count times a share price

Entity lookup: `https://efts.sec.gov/LATEST/search-index?keysTyped={text}`. Answers in 0.2 to 6 seconds. Only hits that carry tickers count. A typed ticker must match exactly. A name must match the entity name without endings such as Inc, Corp, Co, Com (exact, then the start of the name, then all words). When a two word name finds nothing (JPMorgan Chase, Exxon Mobil), the first word is searched once more and the full name matched against those hits.

Filings index: `https://data.sec.gov/submissions/CIK{10 digits}.json`. Gives the tickers, the exchanges and the list of filings. Rules:
- No tickers in this file means not listed. This matters: Exxon Mobil Corp (CIK 34088) now has no tickers, and XOM belongs to ExxonMobil Holdings Corp (CIK 2115436) since July 2026.
- The latest of 10-K, 10-Q, 20-F, 40-F decides the kind of filer. A 20-F or 40-F filer is a foreign company whose US shares stand for shares listed elsewhere (BHP, Rio Tinto plc, Toyota, Shell). The US route is skipped for these and they are refused unless another route answers (BHP and RIO are then answered from the ASX).

Share count: the cover page data of the latest 10-K or 10-Q, from the filing's data file `https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{document}_htm.xml` (or the file named in the filing's `index.json`). The cover page lists every class of stock with its count (`dei:EntityCommonStockSharesOutstanding`), its trading symbol (`dei:TradingSymbol`), its title and its exchange, joined by the class member on the `StatementClassOfStockAxis`. The engine reads the file as a stream and stops shortly after the cover facts. Each listed class is priced at its own price and the values are added up.

Why not only `companyconcept`: `https://data.sec.gov/api/xbrl/companyconcept/CIK{cik}/dei/EntityCommonStockSharesOutstanding.json` holds only counts with no class, so companies with more than one class are missing there (Alphabet gives 404, Berkshire Hathaway and Visa only values from 2009 to 2011). The engine still uses it as a fallback for a company with one listed stock when the cover data cannot be read. A count older than 200 days is never used.

Classes with no trading symbol: Alphabet (Class B), Meta (Class B) and Visa (Classes B1, B2, B3 and C) have share classes that do not trade. Their conversion terms are written in the filing text, not in machine readable data, so they cannot be priced without a guess. The engine refuses these with a plain sentence that names the class, and never gives a partial figure. Berkshire Hathaway works: both classes are listed (BRK.A and BRK.B) and each is priced at its own price.

Price: `https://query1.finance.yahoo.com/v8/finance/chart/{SYM}?range=1d&interval=1d` (`meta.regularMarketPrice`, `meta.regularMarketTime`, `meta.currency`, `meta.longName`). Used only when the currency is USD. Shown to callers as "Public share price feed (not the exchange)", as in the ASX engine. It has no published terms for scripts and may refuse cloud hosts. If it does not answer, the engine refuses with a 503 sentence and never guesses.

Cross check for Nasdaq listed classes only: `https://api.nasdaq.com/api/quote/{SYM}/info?assetclass=stocks` (`data.primaryData.lastSalePrice`). It answered our client with no bot wall, in 0.5 to 6.7 seconds. Same grace and back off rules as the coin cross check. A gap over 3 percent goes in the limits. It shows extended hours prices outside the session, so gaps can be normal then.

SEC access notes: data.sec.gov, efts.sec.gov and www.sec.gov/Archives all answered our client with 200. `https://www.sec.gov/files/company_tickers.json` answered 200 in this check (it was 403 earlier the same day). It is not used, as instructed.

## Choosing the kind

Hints first:
1. A year in the text is taken out ("in 2022", "at the end of 2023").
2. Crypto words with nothing but filler ("the crypto market", "total cryptocurrency market cap"): whole crypto market.
3. Market words ("stock market", "listed domestic", "stock exchange", "bourse", or "exchange" with no company word): a country or Bank group, else a refusal that asks for the country. NYSE or Nasdaq as a market is refused.
4. A country on its own or with plain market words ("Japan", "Kenyan equities"): that market.
5. Coin words ("coin", "token", "crypto"): coins only, by name then ticker.
6. ASX words (".AX", "ASX:", "on the ASX"): ASX only.
7. Company words ("Inc", "Corp", "Ltd", "plc", "shares", "stock", "NASDAQ:", "NYSE:"): US then ASX, never coins.

With no hint:
1. An exact coin name ranked in the top 500.
2. A ticker shaped text that is a coin ticker ranked in the top 100 (so BTC, ETH, SOL, LINK, XRP, USDT mean the coins, not the US funds or companies that share those tickers).
3. A US listed company by exact ticker or name, from a domestic filer.
4. An ASX company: exact code, or a name whose first word matches the listed name, or one of the ASX engine's everyday names (CommBank).
5. Any coin name or ticker ranked in the top 1000.
6. Otherwise a refusal: foreign filer, not listed, or not found, each with its own sentence.

Collisions tested: BTC gives Bitcoin, SOL gives Solana, LINK gives Chainlink (not Interlink Electronics), RIO gives Rio Tinto Limited on the ASX (Rio Tinto plc files a 20-F), BHP gives BHP on the ASX. CSL with no hint gives Carlisle Companies (NYSE: CSL), because a US ticker comes before the ASX; CSL.AX gives CSL Limited. ONE has no top 100 coin and no exact US ticker, so it goes to the ASX code ONE if listed (not in the test).

## Confidence (fixed rule)

| Case | Confidence |
| --- | --- |
| World Bank, year asked by the user | 0.95 |
| World Bank, latest year, no year asked | 0.85 |
| ASX published value | 0.95 |
| Coin, both sources within 2 percent | 0.95 |
| Coin, one source only, or sources 2 to 5 percent apart | 0.9 |
| Coin, sources more than 5 percent apart | 0.75 |
| Whole crypto market (one source) | 0.9 |
| US company, share count times price | 0.85 |

## Hand checks (24 Dec 2026)

| Asset | Engine | Source's own raw reply | Same? |
| --- | --- | --- | --- |
| Tanzania's listed domestic stock market | 9,779,370,000, year 2025 | World Bank API: value 9779370000, date 2025, lastupdated 2026-12-16 | yes |
| BTC | 999,506,991,245 at 17:50:06 UTC | CoinPaprika ticker: market_cap 999506991245, last_updated 2026-12-24T17:50:06Z | yes |
| AAPL | 14,532,182,000 shares times 345.38 = 5,019,125,019,160 | SEC company concept newest value 14532182000 for 2026-10-23; price feed 345.38; product 5019125019160 | yes |
| BHP | 293,916,585,122 Australian dollars times 0.65166 = 191,533,681,861 | ASX header marketCap 293916585122; ECB rate for 2026-12-24 0.65166 | yes |
| Berkshire Hathaway | 480,476 BRK.A and 1,403,805,594 BRK.B shares on 28 Oct 2026 | 10-Q data file for 30 Sep 2026: the same two counts | yes |

## Limits

- World Bank figures are year end values, at best about a year old. The answer says the year.
- Alphabet, Meta and Visa are refused (share classes with no trading symbol). Any other company with an untraded class is refused the same way.
- Foreign companies with US receipts (20-F and 40-F filers) are refused. Companies listed only outside the US and Australia, and private companies, are refused.
- The US price comes from a public feed with no published terms for scripts. It may block cloud hosts. There is then no US answer.
- The share count is from the latest quarterly or annual report, so it can lag buybacks and new shares by up to a few months.
- Company names in capitals on the ASX list are tidied by the ASX engine, which keeps short words in capitals ("RIO Tinto Limited").
- The coin cross check is slow from here and usually misses its 1.5 second window, so most coin answers carry 0.9.
- The coin list takes about 8.5 seconds to load. It is loaded at start up. Until then each coin request uses the search address.
- A cold US company request can take up to about 5 seconds (entity lookup, filings index, filing data file, price). Repeats are under 1 second.
- Bank group totals add up only the member countries that report.

## Fix round, 25 Dec 2026 (names, brackets, share classes, speed)

- Why a plain company name with a legal ending found nothing: the SEC entity lookup (`efts.sec.gov/LATEST/search-index?keysTyped=`) matches the START of a name, and the SEC writes "Corp", not "Corporation". "Dover Corporation" returned only other entities, "Dover" returned DOVER Corp. Some long queries also get a plain server error from the SEC, which is a query with no result, not an outage. Now the name is asked for without its legal ending, then with the SEC's short forms ("corp", "inc", "co"), then the first two words, then the first word, within about 3.5 seconds. A name the SEC has renamed (an old name) is not in the lookup and cannot be found.
- Shapes read by `names.mjs`: `Name (TICKER)`, `Name (NYSE: TICKER)`, `(NASDAQ:TICKER)`, `NYSE: TICKER`, `Name, NYSE: TICKER`, `(CIK 000...)`, `(LEI ...)` (dropped), `.AX` and `(ASX: CODE)`, names in capitals, "Corporation" for "CORP".
- Ticker and name must agree loosely (same letters, one inside the other, or a shared word). When they do not, the name is used and the limits say so; if the name finds nothing, the ticker is used and the limits say so. Confidence 0.8.
- Kind rule (fixed): company when there is a legal ending, an exchange in brackets, a CIK or an "NYSE:" prefix; token when there is a coin word; otherwise a coin when the name is a coin in the top 500, or the bracket symbol is a coin symbol whose coin name agrees with the name (top 1000), or a bare ticker is a coin in the top 100; then US, then ASX, then any coin in the top 1000.
- Cover page fix: a listing line with no class (symbol HRL) and a share count tagged `us-gaap:CommonStockMember` were not joined, so Hormel and Hershey found "no listed class". They are now joined when the main class is plain common stock or class A.
- Share count source compared. Newest `dei:EntityCommonStockSharesOutstanding` in company facts (companyconcept) is the same number as the cover page for one class companies (Pfizer 5,699,853,733 on 28 Oct 2026, both). For several classes it is wrong or old: Meta and Alphabet give 404, Visa newest value is 2010, Comcast 2009. So the cover page of the latest 10-K or 10-Q (every class, own count, own symbol) stays the primary source and company facts stays the fallback for one listed stock.
- Untraded share class (Alphabet class B, Meta class B, Visa B and C, Hershey class B): the class has no price of its own, so it is counted at the price of the main traded class (class A when there is one, otherwise the largest traded class). This is the usual way a market value is worked out. The first sentence gives that figure, the limits name the class, its count and the price used, and also give the traded classes alone. Confidence 0.75. Checked 25 Dec 2026 against a public feed: Alphabet 3.58 trillion against 3.60 trillion. Where a class converts at a rate other than one for one (Visa B and C) the figure is still share count times price, and the limits say which price was used.
- Foreign filers (20-F, 40-F): answered only when the cover page lists no depositary receipt at all and the ordinary share is itself listed in the US in dollars (Spotify). Confidence 0.6, and a note says it is a foreign filer. Toyota, BHP style receipts stay refused (BHP is answered from the ASX).
- Old share counts: up to 200 days no note; 200 to 800 days answered with the age in the limits (annual filers); older is refused.
- Price: the chart feed on query1, then query2, and the last good price (marked old in the limits) when both are down.
- Second public figure compared on 24 Dec 2026 (stockanalysis.com market cap pages): Pfizer 152.24 billion (ours 152,243,093,208, 0.0 percent), IBM 268.92 billion (ours 268,915,222,647, 0.0 percent) and one mid sized company at 0.0 percent. Multi class: Alphabet as above.
- World Bank latest year: `mrnev=1` returns the newest year that has a value (2025 for most markets, lastupdated 2026-12-16). Our answer says "end of 2025", as_of 2025-12-31.
- Start up: `warm()` loads the lists, then reads the SEC filing and index of about 60 common companies in the background (gentle, about 150 ms apart). Set `BACKCAST_NO_COMPANY_WARM=1` to skip it (the test does).
