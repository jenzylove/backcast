# Published interest rates: sources

Topic LOAN_INTEREST_RATE_QUOTE_GENERAL. Scored field `rate_pct`, annual percent, as the publisher prints it.
Every source below answered a plain keyless request from this machine on 2026-12-24 and was checked against the
publisher's own figure. The table of rates is `src/engines/rates/instruments.mjs`.

## Sources used

| Source | URL pattern | Rates | Fresh |
|---|---|---|---|
| New York Fed Markets API | `https://markets.newyorkfed.org/api/rates/{secured/sofr, secured/sofrai, unsecured/effr, unsecured/obfr, secured/tgcr, secured/bgcr}/last/1.json`; a past day: `.../search.json?startDate=&endDate=` | SOFR, 30/90/180 day SOFR averages, EFFR, OBFR, TGCR, BGCR | next business day, about 8am New York |
| FRED public CSV, no key | `https://fred.stlouisfed.org/graph/fredgraph.csv?id={SERIES}&cosd=&coed=` (last row with a number; empty and "." rows skipped; rows after today skipped, IORB lists future days) | DPRIME, DFEDTARU, DFEDTARL, DPCREDIT, IORB, RRPONTSYAWARD, MORTGAGE30US, MORTGAGE15US, DGS1MO, DGS3MO, DGS6MO, DGS1, DGS2, DGS3, DGS5, DGS7, DGS10, DGS20, DGS30, TERMCBCCALLNS, TERMCBCCINTNS, TERMCBPER24NS, RIFLPBCIANM60NM, RIFLPBCIANM72NM, TERMCBAUTO48NS; ECB spare series ECBDFR, ECBMRRFR, ECBMLFR, ECBESTRVOLWGTTRMDMNRT | daily series one to two business days late (DPRIME was at 2026-12-14 on 2026-12-24); PMMS on release Thursday; G.19 rates once a quarter (latest 2026-08) |
| Treasury Fiscal Data | `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?filter=security_desc:eq:{desc},security_type_desc:eq:{type}[,record_date:lte:{day}]&sort=-record_date` | average interest rates on bills, notes, bonds, TIPS, FRN, total marketable, total non marketable, total interest bearing debt | monthly, month end (latest 2026-11-30) |
| ECB Data Portal | `https://data-api.ecb.europa.eu/service/data/{FM/D.U2.EUR.4F.KR.DFR.LEV, FM/D.U2.EUR.4F.KR.MRR_FR.LEV, FM/D.U2.EUR.4F.KR.MLFR.LEV, EST/B.EU000A2X2A25.WT}?lastNObservations=1&format=csvdata` | deposit facility, main refinancing, marginal lending, €STR | same day; but the service takes 4 to 6 seconds, often more |
| Bank of England Database | `https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=DD/Mon/YYYY&Dateto=now&SeriesCodes={IUDBEDR,IUDSOIA}&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N` | Bank Rate, SONIA | Bank Rate same day; SONIA next business day (blank cell until then) |
| Bank of Canada Valet | `https://www.bankofcanada.ca/valet/observations/{V39079,V39078,V80691311,AVG.INTWO}/json?recent=5` or `?start_date=&end_date=` | target for the overnight rate, Bank Rate, prime rate (weekly), CORRA | daily, prime weekly |
| Riksbank SWEA | `https://api.riksbank.se/swea/v1/Observations/Latest/SECBREPOEFF`, a past day `.../Observations/SECBREPOEFF/{from}/{to}` | policy rate | daily |
| Banco Central do Brasil SGS | `https://api.bcb.gov.br/dados/serie/bcdata.sgs.{432,1178}/dados?formato=json&dataInicial=dd/MM/yyyy&dataFinal=dd/MM/yyyy` | Selic target (432), annualised effective Selic (1178) | daily; series 432 also lists days up to the next meeting, those are cut at today |

Cache in memory: daily series 30 minutes, weekly and slower 6 hours, past windows 7 days. One attempt per read,
8 second limit (ECB 6 seconds, with the FRED copy read at the same time as a spare).

## Checked by hand (2026-12-24)

- SOFR 4.19 for 2026-12-23: NY Fed API and FRED SOFR agree.
- 30 day SOFR average 4.05675 for 2026-12-24: NY Fed sofrai and FRED SOFR30DAYAVG agree.
- EFFR 4.14 for 2026-12-23, target range 4.00 to 4.25: NY Fed EFFR record carries the same range as FRED DFEDTARL/U.
- Prime 7.25 (FRED DPRIME, last row 2026-12-14). 30 year PMMS 7.21 and 15 year 6.59 for 2026-12-24.
- 10 year Treasury 5.02 for 2026-12-22: FRED DGS10 equals the Treasury daily par yield curve XML for that day.
- ECB deposit facility 2.75 (FRED ECBDFR changes on 2026-12-23; ECB API shows 2.75 for 2026-12-24).
- Bank Rate 4 and SONIA 3.9848 for 2026-12-22 (BoE CSV and FRED IUDSOIA agree).
- Bank of Canada overnight target 2.75, prime 4.95, CORRA 2.8200 for 2026-12-23. Riksbank policy rate 2 for 2026-12-23.
- Average rate on Treasury bills 4.101 for 2026-11-30.

## Tried and not used

- Reserve Bank of Australia statistics CSV (`https://www.rba.gov.au/statistics/tables/csv/f1.1-data.csv`): 403 Access Denied to a script. Dropped.
- US Treasury daily yield curve XML (`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=YYYYMM`): works and is a day or two fresher than FRED, but the reference convention reads yields from FRED, so it is used only as the second route in the test.
- Federal Reserve Data Download Program (H.15 CSV): works for EFFR; not needed while FRED answers.
- FRED with a short `cosd` window once returned only the header for weekly series; the reader then reads the full file.

## Not covered

Per lender quotes and APRs, term SOFR (CME licence), LIBOR, EURIBOR, gilt and other government bond yields outside the
US, any country outside US, euro area, UK, Canada, Sweden and Brazil, used car loans, mortgage terms other than 15 and 30
year fixed, personal loan terms other than 24 month, the SOFR index (it is an index, not a rate).
