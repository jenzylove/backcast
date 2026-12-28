# US share price sources

Checked live on 24 Dec 2026 (the market had closed early at 13:00 New York time that day).

## 1. Yahoo Finance public chart feed (the answer)

`https://query1.finance.yahoo.com/v8/finance/chart/{SYMBOL}?range=1d&interval=1m`

No key. Answers in 0.2 to 0.7 seconds. Same host and access pattern as `src/engines/cap/us.mjs`, with a 6 second timeout and one quick retry on a server error.

Fields used from `chart.result[0].meta`: `regularMarketPrice`, `regularMarketTime`, `chartPreviousClose` (with `range=1d` this is the previous session close, checked against the second last daily close from `range=5d` for 17 tickers), `previousClose`, `exchangeName`, `fullExchangeName`, `instrumentType`, `currency`, `longName`, `shortName`.

Notes from checking it:
- Share classes are written with a dash: BRK-B works, BRK.B gives 404. GOOG and GOOGL are two different symbols.
- ETFs (SPY, QQQ, GLD) have `instrumentType` ETF. ADRs (TSM, BABA, SHEL) are EQUITY and quoted in USD.
- `exchangeName` codes that count as a US exchange: NMS, NGM, NCM (Nasdaq), NYQ (NYSE), PCX (NYSE Arca), ASE (NYSE American), BTS (Cboe BZX). An OTC ADR (NSRGY) has another code and is refused.
- In the pre market or after hours, `regularMarketPrice` and `regularMarketTime` stay at the last regular session trade. That is the figure given, and the sentence says so.
- Other instrument types come back from the same feed and are refused: INDEX (^GSPC), CRYPTOCURRENCY (BTC-USD), CURRENCY (EURUSD=X), FUTURE (GC=F), MUTUALFUND (FXAIX). A delisted symbol such as OZL answers with type ECNQUOTE and no price, and is refused as having no price. Unknown symbols give 404.
- A symbol in another currency (VOD.L, in GBp) would be refused as not in US dollars. Foreign exchange suffixes are refused before any request.

## 2. Nasdaq public quote feed (cross check and labelled fallback)

`https://api.nasdaq.com/api/quote/{SYMBOL}/info?assetclass=stocks` (`assetclass=etf` for funds)

No key. Answers in 0.3 to 1 second. Reads `data.primaryData.lastSalePrice`, `netChange`, `percentageChange`, `data.companyName`, `data.exchange`, `data.marketStatus`.

- Share classes use a dot here: BRK.B works, BRK-B does not. The engine converts.
- An ETF under `assetclass=stocks` answers "Symbol not exists". The engine then asks `assetclass=etf`.
- After the close this feed can show an after hours sale, so its price can sit a little away from the regular close (BRK.B 588.50 against 587.84). The gap is published as `check_gap_percent`. The two are never averaged.
- Used as the cross check when it answers within 2 seconds of the main feed. Used as the fallback, and labelled so, only when the main feed does not answer. In the fallback case the feed gives only a date, so the time is the close of the last session from the calendar (or no time when the market is open).
- After three failures in a row it is left alone for five minutes.

## 3. SEC company list (names to tickers)

`https://efts.sec.gov/LATEST/search-index?keysTyped={TEXT}`, same lookup as `findUS` in `src/engines/cap/us.mjs`. The engine reads it directly so it can see ties: a name that fits two companies equally (Delta) is refused with the top matches. A class word ("class B", "series C") picks the class ticker. Alphabet maps class A to GOOGL and class C to GOOG.

## 4. Trading calendar

`src/engines/us/calendar.mjs`, source https://www.nyse.com/markets/hours-calendars (redirects to /trade/hours-calendars).
Read on 24 Dec 2026: full day holidays and early closes for 2026, 2027 and 2028 match the page. 2025 is from the exchange's earlier notice (includes the 9 Jan 2025 day of mourning). Regular session 09:30 to 16:00, 13:00 on early closes. Outside 2025 to 2028 the market state is `unknown` and the answer says the calendar is not loaded.

## Not covered

Pre market and after hours prices (never given). Real time tick data. OTC and foreign listed shares. Mutual funds, indexes, futures, crypto, currency pairs. A company name that fits two companies. Foreign filers by name resolve only if the SEC list gives them a US ticker.
