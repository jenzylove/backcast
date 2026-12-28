# Filing count sources

Checked live on 24 and 25 Dec 2026 from the build machine with our client name (`backcast/0.1 (public data client)`).

## The question

Topic REGULATORY_FILING_MONITOR_GENERAL (judged). Params `entity` ("Company, product or concern") and `period`. Scored field `filing_count` (filings, whole number). Also `entity`, `filings` (titles newest first), `urls` (same order).

## 1. SEC company lookup: EDGAR company search box

`https://efts.sec.gov/LATEST/search-index?keysTyped=TEXT`

- Returns at most 10 filers, each with CIK, name and tickers, plus an EDGAR lookup `rank`.
- Answers a server error now and then for a text it answers a moment later (seen for "Ozempic" and "JPMorgan Chase"). The engine tries three times with a pause, then tries the name without Inc or Corp.
- Big listed names can be pushed out of the 10 results by related filers ("Bank of America" gives banks and trusts but not CIK 70858). When the results show the name in use, the engine asks again with corp, inc or co added.
- Matching rules are in `src/engines/filings/sec.mjs` (`choose`). Lower case single words ("safety", "lithium", "tesla") are read as concerns, not companies.
- `https://www.sec.gov/files/company_tickers.json` answered with SEC's "request rate threshold" page for our client name, so it is not used. `findUS` in `cap/us.mjs` was not reused because it only returns listed domestic filers with a CIK; this engine needs foreign and unlisted filers too. Its EFTS URL and matching idea were copied.

## 2. SEC filing list: submissions files

`https://data.sec.gov/submissions/CIK##########.json` and the history files named in `filings.files`, `https://data.sec.gov/submissions/CIK##########-submissions-NNN.json`.

- `filings.recent` holds at least the newest 1000 filings or about a year (JPMorgan: 26,499 rows back to 2025-12-23). History files carry `filingFrom` and `filingTo`; the engine reads every file whose range meets the window, so the count is complete. More than 8 files in one window is answered from the full text search by CIK (section 4), not refused.
- Fresh: Apple's list had filings accepted at 23:31 UTC on 23 Dec 2026. Cached 10 minutes; history files a day.
- Each row: accession number, filing date, acceptance time, form, items (8-K), report date, primary document. Links are the EDGAR index page `https://www.sec.gov/Archives/edgar/data/CIK/ACCESSIONNODASHES/ACCESSION-index.htm`.
- The list holds filings others make about the company (Form 3, 4, 5, 144, Schedule 13G). They are counted when no form is named, as EDGAR lists them.
- SEC renamed SC 13D and SC 13G to SCHEDULE 13D and SCHEDULE 13G; both names count as the same form.
- Pacing: one request start every 125 ms across the process (8 a second at most, SEC asks for at most 10). The lookup, filing lists and full text search share this one gate.
- Speed: lists are kept as the columns SEC sends and rows are built only for filings inside the window. A copy older than 10 minutes is served at once while a new one is read in the background (up to a day old; a failed refresh keeps the last good copy), except for a window that reaches today or yesterday, which always waits for a list read in the last 10 minutes. The 14 biggest filers are read again every 9 minutes. `warm()` reads 14 big filers at start up (about 5 seconds in the background, some tens of MB). After that JPMorgan (26,000 listed filings) answers a one month window in about 0.1 to 0.3 seconds; a cold read of its list is 1.3 to 1.7 seconds, almost all of it the download.

Hand checks (recounted from the raw JSON in the test): Apple last 12 months 104; Apple 10-K 2024 1; Apple 10-K 2015 to 2024 10 (history file 001); Tesla 8-K 2025-Q3 5; Bank of America 2025-Q1 2,166 (2 history files); Ford 2025 137; Apple 10-K and 10-K/A 2000 to 2010 11; Microsoft 10-Q 2024 3.

## 3. US Federal Register document search

`https://www.federalregister.gov/api/v1/documents.json?conditions[term]=TERM&conditions[publication_date][gte]=START&conditions[publication_date][lte]=END&per_page=100&order=newest`

- `count` is the number of documents whose text matches the words (not a phrase search unless the caller quotes it). Titles, type, agencies, `html_url` and `pdf_url` for the newest 100.
- The count stops at 10,000 ("safety" 2015 to 2026 gives exactly 10000), so a count at 10,000 is refused.
- No key. Answers in 0.4 to 1.5 seconds, once 6.8 seconds for a large result. Cached 10 minutes.
- Hand checks: "lithium batteries" 2026 to date 105; "PFAS" 2025-01-01 to 2025-06-30 15; "Apple" 2025 106.

## Not covered

- Companies House and other national registers (only SEC EDGAR for companies).
- Filing contents: the engine counts and lists, it does not read what a filing says.
- Federal Register public inspection documents not yet published.

## 4. SEC full text search (all filers, items, deep windows)

`https://efts.sec.gov/LATEST/search-index?q=PHRASE&forms=FORM&ciks=CIK10&dateRange=custom&startdt=YYYY-MM-DD&enddt=YYYY-MM-DD&from=N` (the JSON behind sec.gov/edgar/search, 2001 onward, 100 hits a page, keyless, our client name).

Verified by hand:
- With no phrase one hit is one filing. With a phrase one hit is one document (a filing with exhibits can hit twice), so hits are de duplicated by accession number.
- `forms=8-K` matches 8-K and 8-K/A; `forms=8-K/A` matches amendments only. Form F alone = total(F) minus total(F/A): 8-K in Dec 2023 gave 4,667 minus 125 = 4,542, and reading every hit of every day of that month gave 4,542 filings of form 8-K and 125 of 8-K/A. A comma list of forms is NOT a union (gave wrong totals), so one form per request.
- `hits.total` is exact up to 10,000 ("eq"); above it says "gte" and the engine splits the window into four parts at a time and adds.
- Each hit of a Form 8-K has `items`. There is no item filter (`items=5.02` is ignored). The engine searches the item number as a search word (`"5.02"`), reads the hits and keeps filings whose own item list holds the item. The phrase `"Item 5.02"` missed 3 of 305 filings in one week (written another way), the bare number found all 305. Amendments (8-K/A) that list the item are counted and the answer says how many there are.
- When the number gives more than 2,000 hits (too slow to read), the phrase is used and the answer says it can miss about 1 in 100; if that is too big too, the count is of documents that contain the phrase and the answer says so.
- By CIK (`ciks=`) the total equalled the filing list: Apple 2024 100, JPMorgan Nov 2026 2,105, Bank of America 2025-Q1 2,166, Apple Form 4 2024 46. Over five years of JPMorgan it differed by 2 in 104,352 (the search holds one extra filing in two half years). Used only when a window needs more than 8 history files.
- Server errors (500) come now and then for a request that works a moment later, so reads are tried again up to 4 times. `forms=SCHEDULE 13G/A` kept answering 500, so for a form whose amendment total cannot be read the count includes amendments and says so.
- Deep paging (from above about 2,000) sometimes answers 500; that is why item lists stop at 2,000 hits.
- Not usable: https://www.sec.gov/Archives/edgar/full-index/ and daily-index answer 403 "undeclared automated tool" to our client name, so the form index files could not be used as a second route. Not worked around. The test checks bare form and item counts by reading every hit of every day instead (8-K, 3 days: 682; S-1, Nov 2026: 67; Item 3.01 and Item 5.02 recounted from each filing's own item list).

Coverage: Forms 3, 4, 5, 144, 13F, D, SC 13G and prospectuses are in the index (Form 4 in one week of March 2024: 8,652). Forms before 2001 are not; a window starting earlier is counted from 2001 and says so. 10-KT, 10-K405, N-PORT returned nothing in the weeks tried.

## What changed on 25 Dec

- A period of latest, most recent, newest, current, recent, now, today, an empty or unreadable period is not refused: last 12 months, newest filing first, confidence minus 0.1.
- Dates the wrong way round are swapped; a start before 1994 is moved to 1994; a future period counts zero.
- A name that fits several filers answers for the best (exact name, then a listed ticker, then the highest lookup rank), lists the others, confidence minus 0.15.
- A bare form, an item of Form 8-K and a topic phrase with the SEC named are counted across all filers from section 4.
