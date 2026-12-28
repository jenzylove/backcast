# Foreign exchange sources

Handlers: `fxRate` (/v1/fx/rate) and `fxConvert` (/v1/fx/convert), in `src/engines/fx/`.

## Live quote (primary)
- `https://query1.finance.yahoo.com/v8/finance/chart/XXX=X?interval=1m&range=1d`, XXX per one US dollar. Read `meta.regularMarketPrice`, `meta.regularMarketTime`, `meta.currency`.
- Called the same way as the share price reads in cap and asx: the shared `fetchJson` with the `backcast/0.1` client name, 6 second timeout, one retry on a server error. No key.
- Verified by hand: CAD, EUR, SEK, JPY, NGN, GBP, KRW, CHF answer with a quote a few minutes old. XAU=X answers 404 (metals are refused anyway).
- Cached 20 seconds per currency, repeated reads share one request. A quote older than 4 days is not used.
- Pairs are always worked out through the US dollar (rate = target per USD divided by source per USD). Direct cross symbols such as EURGBP=X were compared in the test: within 0.3 percent.

## Daily cross check and fallback
- `https://api.frankfurter.dev/v1/{day}?base=XXX&symbols=USD` through `usdRate` in grid/fx.mjs (European Central Bank reference rates, one per business day, about 30 currencies). Inverted to give currency per USD.
- Shown as `reference_rate`, `reference_date`, `gap_percent`. Never averaged. Used alone only when the live quote is missing or older than 4 days, and then labelled.
- A gap above 2 percent adds a limitation.

## Market state
Fixed rule: closed from Friday 22:00 UTC to Sunday 22:00 UTC. The exact hour moves by one with US clocks. Public holidays are not modelled (the market stays open).

## Not covered
Metals, crypto, retired euro currencies (refused). Currencies the live feed does not quote (404 no_quote unless the ECB list has them). Historic rates. Bid and ask. Names shared by many currencies (peso, rupee, dinar, franc...) need a code.
