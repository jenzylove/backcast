# ASX share price sources

Checked live on 24 Dec 2026, about 22:40 Sydney time (the market was closed).

## 1. The exchange feed behind asx.com.au (the answer)

`https://asx.api.markitdigital.com/asx-research/1.0/companies/{CODE}/header`

No key. Answers in about 0.3 to 1.2 seconds. The reply says it may be reused for 5 seconds.

Fields returned: `symbol`, `displayName`, `priceLast`, `priceChange`, `priceChangePercent`, `priceBid`, `priceAsk`, `volume`, `marketCap`, `sector`, `industryGroup`, `securityType` (1 for a share, 7 for an ETF), `dateListed`, `xid`, `statusCode`.

What it does not return: the time of the last trade, a market open or closed flag, or an open, high or low. The engine therefore takes the time from the second source (see below) and says so when it cannot.

Notes from checking it:
- Prices carry float noise (58.660000000000004). The engine rounds to 4 decimals.
- The previous close is `priceLast - priceChange`. It matches `priceClose` on the key statistics page for WES, IOZ, BHP.
- `statusCode` holds dividend and entitlement markers (CD, XD, RE, XE, CB, XR, XC, CE, XB, XQ). We saw no suspension or halt code in any of 2,064 securities, so the feed gives no halt flag we can rely on.
- ETFs work (VAS, IOZ).
- A code that does not exist, or a US ticker (ZZZZ, AAPL), gives HTTP 400 with "Symbol not found". A delisted code (OZL) gives the same.
- 207 codes on the official company list also give "Symbol not found" (for example ACT, AFT, AC1). The engine refuses these with the "no price" sentence, because they are listed.
- Only a clear "Symbol not found" reply counts as not listed. A block or a rate limit counts as the feed being down, so a listed share is never called unlisted.
- 9 listed codes exist but have no last price (ABC, ARY, IGM, MBM, MRL, MAV, ZOR, VHP, XL8). The engine refuses these with a "no price" sentence.
- 524 of 2,064 securities show volume 0 and a price from an earlier day. That is normal for thinly traded shares. The price is still the last traded price.
- Delay: ASX public quotes are about 20 minutes delayed. We could not measure the delay live because the market was closed during the check. After the close the figure is the final price of the day (CBA 161.1 equals the close seen on the second source).
- When the market is closed or on a weekend the feed keeps the last session's figures. Nothing in the reply tells you which day they are from.

Sibling endpoints checked on the same feed:

| Endpoint | Verified | What it adds |
| --- | --- | --- |
| `companies/{CODE}/key-statistics` | yes | `priceClose` (previous close), day high and low, 52 week high and low, average volume, dividend dates and amounts, earnings per share, price to earnings, number of shares, ISIN |
| `companies/{CODE}/about` | yes | description, directors, addresses |
| `companies/{CODE}/announcements` | yes | recent announcements with date, headline, type, price sensitive flag |
| `markets/announcements` | yes | latest announcements across the market |

Not found (HTTP 404 for every guess): price history, daily closes, chart, intraday, trades, depth, dividends, market status, trading halts. Because no history endpoint on this feed was verified, the optional `date` parameter is not built.

## 2. Second public source (cross check and fallback only)

`https://query1.finance.yahoo.com/v8/finance/chart/{CODE}.AX?interval=1d&range=5d`

No key, works from a script with a plain user agent. Fields used: `meta.regularMarketPrice`, `meta.regularMarketTime` (time of the last trade, for example 1798081804 is 03:10:04 UTC for BHP), `meta.regularMarketChangePercent`, `meta.currency` (must be AUD), the daily `close` list (for the previous close). Prices matched the exchange feed to the cent for every code checked.

Use in the engine:
- It is asked at the same time as the exchange. Once the exchange has answered it gets 1.5 more seconds, then the engine answers without it.
- After three misses in a row it is left alone for five minutes, so a blocked second source never slows answers.
- If its price is within 1 percent of the exchange price, its trade time is used as the time of the price.
- If it differs by more than 1 percent, the exchange price is still given and a limits sentence says a second source showed a different price.
- If the exchange feed does not respond (two tries, 5 seconds each), the engine answers from this source, labels it as not the exchange, and says so in the limits. If it fails too, the reply is a 503 refusal.
- It is never averaged with the exchange price.

Gaps: it is an unofficial feed with no published terms for scripts and may start refusing scripts. Its history was not used for the exchange only `date` parameter.

Tried and rejected: Stooq (no usable page for ASX codes from a script).

## 3. Official list of listed companies

`https://www.asx.com.au/asx/research/ASXListedCompanies.csv`

Still published. 2,064 rows, columns: company name, ASX code, GICS industry group. The first line is a date stamp and the second is blank. Cached for one day (disk and memory). Used to turn names into codes.

Gaps: the list has no ETFs or other funds (VAS and IOZ are missing), so those only work as codes. A code typed in capitals that is not on the list (GOLD, A200, NDQ) is asked from the exchange as a code first, and only if the exchange has no such code does the best name match get asked. Company names are capitals with trailing dots (for example "COMMONWEALTH BANK OF AUSTRALIA."). A short table of everyday names (CommBank, Woolies and a few more) sits in `src/engines/asx/resolve.mjs`. If the list cannot be fetched and no copy is held, only codes and that short table work.

## 4. The exchange trading calendar

`https://www.asx.com.au/markets/market-resources/trading-hours-calendar/cash-market-trading-hours/trading-calendar`

Read on 24 Dec 2026. The closed days and early closes for 2026 and 2027 are copied into `src/engines/asx/calendar.mjs`.

| Year | Closed | Early close at 14:10 |
| --- | --- | --- |
| 2026 | 1 Jan, 26 Jan, 3 Apr, 6 Apr, 8 Jun, 25 Dec, 28 Dec | 24 Dec, 31 Dec |
| 2027 | 1 Jan, 26 Jan, 26 Mar, 29 Mar, 14 Jun, 27 Dec, 28 Dec | 24 Dec, 31 Dec |

Anzac Day falls on a Saturday in 2026. In 2027 the exchange trades on Monday 26 April.

Gap: years after 2027 are not loaded. For those the weekday rule applies and the answer says so.

## Time of the price and market state

The exchange does not give a time, so:
1. Market state comes from the calendar only: open on a trading day from 10:00 until the closing auction ends (16:12, or 14:12 on an early close day), closed otherwise.
2. Time of the price is the second source's last trade time when it agrees with the exchange.
3. Otherwise, when the market is closed, it is the closing auction time (16:10, or 14:10 on an early close day) of the most recent finished trading day, and when open it is now less 20 minutes. A limits sentence says so.
4. In the first minutes of a session the delayed feed still shows the previous session. The answer says the market is open but no trade for today is showing yet.
5. When the market is open and the last trade in a security is more than 45 minutes old, a limits sentence says it may be paused or thinly traded. The market state stays open.
6. The engine never reports "halted" because the feed gives no halt flag.

Checked with fixed clock times in `test/asx-calendar.mjs` (19 of 19) and in `test/asx-replay.mjs` (4 of 4 with live prices).
