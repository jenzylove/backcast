// The World Bank series we carry, each with the plain words people use for it. Picked by fixed rules, no language model.
// Every code was read live on 25 Dec 2026 and returned values for many countries (see docs/spikes/macro-sources.md).
// Entry: [id, code, name, unit text, patterns, extra]. The first pattern list entry that matches the most text wins,
// and on a tie the entry earlier in this table wins, so specific series come before general ones.
// The text is lower case with every sign turned into a space before the patterns see it ("%" becomes "pct").

const P = 'percent';
const T = [
  // Unemployment and work
  ['unemp_youth', 'SL.UEM.1524.ZS', 'the youth unemployment rate', `${P} of the youth labour force`, [/youth (unemploy\w*|jobless\w*)/, /unemploy\w*.{0,40}\b(youth|young|15 24|under 25)\b/, /\b(young people|young workers|young adults)\b.{0,30}(unemploy\w*|jobless\w*)/, /(unemploy\w*|jobless\w*)\w*.{0,20}\byoung/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['unemp_female', 'SL.UEM.TOTL.FE.ZS', 'the female unemployment rate', `${P} of the female labour force`, [/\b(female|women|womens)\b.{0,30}(unemploy\w*|jobless\w*)/, /(unemploy\w*|jobless\w*)\w*.{0,40}\b(female|women)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['unemp_male', 'SL.UEM.TOTL.MA.ZS', 'the male unemployment rate', `${P} of the male labour force`, [/\b(male|men|mens)\b.{0,30}(unemploy\w*|jobless\w*)/, /(unemploy\w*|jobless\w*)\w*.{0,40}\b(male|men)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['lfp_female', 'SL.TLF.CACT.FE.ZS', 'the female labour force participation rate', `${P} of women aged 15 and over`, [/\b(female|women|womens)\b.{0,40}(participation|economically active)/, /(participation|economically active).{0,40}\b(female|women)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['lfp_male', 'SL.TLF.CACT.MA.ZS', 'the male labour force participation rate', `${P} of men aged 15 and over`, [/\b(male|men|mens)\b.{0,40}(participation|economically active)/, /(participation|economically active).{0,40}\b(male|men)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['lfp', 'SL.TLF.CACT.ZS', 'the labour force participation rate', `${P} of people aged 15 and over`, [/labou?r force participation/, /\bparticipation rate\b/, /\blfpr\b/, /economically active/, /\bparticipation\b/], { tag: 'modelled ILO estimate', labour: true }],
  ['emp_female', 'SL.EMP.TOTL.SP.FE.ZS', 'the female employment to population ratio', `${P} of women aged 15 and over`, [/\b(female|women|womens)\b.{0,40}\bemploy\w*/, /\bemploy\w*.{0,40}\b(female|women)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['emp_male', 'SL.EMP.TOTL.SP.MA.ZS', 'the male employment to population ratio', `${P} of men aged 15 and over`, [/\b(male|men|mens)\b.{0,40}\bemploy\w*/, /\bemploy\w*.{0,40}\b(male|men)\b/], { b: 15, tag: 'modelled ILO estimate', labour: true }],
  ['emp_agri', 'SL.AGR.EMPL.ZS', 'employment in agriculture', `${P} of total employment`, [/employ\w* in agricultur\w*/, /agricultur\w* employment/, /(workers|jobs|people) (employed )?in agricultur\w*/, /share of (employment|workers|jobs) in agricultur\w*/, /agricultur\w* (jobs|workers|workforce)/], { b: 15, tag: 'modelled ILO estimate' }],
  ['emp_ind', 'SL.IND.EMPL.ZS', 'employment in industry', `${P} of total employment`, [/employ\w* in industr\w*/, /industr\w* employment/, /(workers|jobs|people) (employed )?in industr\w*/], { b: 15, tag: 'modelled ILO estimate' }],
  ['emp_srv', 'SL.SRV.EMPL.ZS', 'employment in services', `${P} of total employment`, [/employ\w* in services?/, /services? employment/, /(workers|jobs|people) (employed )?in services?/], { b: 15, tag: 'modelled ILO estimate' }],
  ['emp_vuln', 'SL.EMP.VULN.ZS', 'vulnerable employment', `${P} of total employment`, [/vulnerable (employment|workers|jobs)/], { b: 15, tag: 'modelled ILO estimate' }],
  ['emp_wage', 'SL.EMP.WORK.ZS', 'wage and salaried workers', `${P} of total employment`, [/wage and salaried/, /salaried workers/], { b: 15, tag: 'modelled ILO estimate' }],
  ['emp', 'SL.EMP.TOTL.SP.ZS', 'the employment to population ratio', `${P} of people aged 15 and over`, [/employ\w* (to|per|and) population/, /employ\w* population ratio/, /\bemployment (rate|ratio)\b/, /employed (share|ratio)/, /\bepr\b/, /share of (the )?population (that is |in )?employed/], { tag: 'modelled ILO estimate', labour: true }],
  ['unemp', 'SL.UEM.TOTL.ZS', 'the unemployment rate', `${P} of the labour force`, [/unemploy\w*/, /jobless\w*/, /out of work/, /\bunemployed\b/], { tag: 'modelled ILO estimate', labour: true }],

  // Prices, growth
  ['gdp_pc_growth', 'NY.GDP.PCAP.KD.ZG', 'GDP per capita growth', `${P} a year`, [/gdp per capita growth/, /growth (rate )?(of|in) (real )?gdp per capita/, /per capita (gdp |income |economic )?growth/, /gdp per capita (annual )?(growth|change)/, /growth.{0,30}per capita/], { b: 15,}],
  ['gni_growth', 'NY.GNP.MKTP.KD.ZG', 'GNI growth', `${P} a year`, [/\bgni growth\b/, /\bgnp growth\b/, /gross national (income|product) growth/], {}],
  ['exp_growth', 'NE.EXP.GNFS.KD.ZG', 'export growth', `${P} a year`, [/exports?.{0,40}growth/, /growth.{0,25}\bexports?\b/], { b: 15,}],
  ['imp_growth', 'NE.IMP.GNFS.KD.ZG', 'import growth', `${P} a year`, [/imports?.{0,40}growth/, /growth.{0,25}\bimports?\b/], { b: 15,}],
  ['gdp_deflator', 'NY.GDP.DEFL.KD.ZG', 'inflation measured by the GDP deflator', `${P} a year`, [/gdp deflator/, /deflator/, /inflation.{0,30}\bgdp\b/], { b: 15,}],
  ['cpi', 'FP.CPI.TOTL.ZG', 'consumer price inflation', `${P} a year`, [/inflation/, /\bcpi\b/, /consumer prices?/, /cost of living/, /price (rise|rises|increases?|growth|inflation)/, /rate of price/], {}],
  ['pop_urban_growth', 'SP.URB.GROW', 'urban population growth', `${P} a year`, [/urban population (growth|change|increase)/, /urban(isation|ization)? growth/, /growth (rate )?(of|in) (the )?urban population/, /urban growth/], { b: 15,}],
  ['pop_growth', 'SP.POP.GROW', 'population growth', `${P} a year`, [/population growth/, /growth (rate )?(of|in) (the )?(total )?population/, /population (rate of )?(change|increase)/, /demographic growth/], {}],
  ['money_growth', 'FM.LBL.BMNY.ZG', 'broad money growth', `${P} a year`, [/broad money growth/, /growth (in|of) (the )?broad money/, /money supply growth/, /\bm2 growth\b/, /growth (in|of) (the )?money supply/], { b: 15,}],
  ['gdp_growth', 'NY.GDP.MKTP.KD.ZG', 'real GDP growth', P, [/\bgdp\b.{0,25}\bgrowth\b/, /growth (rate )?(of|in) (the )?(real )?(gdp|economy)/, /economic growth/, /real gdp/, /gdp (expansion|rate)/, /growth of the economy/, /\boutput growth\b/, /\beconomic expansion\b/, /\bexpansion (rate|pace)\b/, /\bpace of (economic |gdp )?growth\b/, /^(annual |real |economic |gdp )?growth pace$/, /^(?!.*(credit|wage|sales|revenue|profit|income|investment|trade|loan|money|export|import|consumption|price|productivity|employ|jobs?|earnings|population|capita|urban|output per)).*\bgrowth rate\b/, /^(annual |real |economic )?growth( rate| pct)?$/], {}],

  // Trade and balance of payments
  ['trade_balance', 'NE.RSB.GNFS.ZS', 'the external balance on goods and services', `${P} of GDP`, [/trade (balance|surplus|deficit)/, /net exports/, /external balance/, /balance of trade/], { b: 15,}],
  ['exp_high', 'TX.VAL.TECH.MF.ZS', 'high technology exports', `${P} of manufactured exports`, [/high ?tech\w* exports?/, /exports? of high ?tech\w*/], { b: 15,}],
  ['trade', 'NE.TRD.GNFS.ZS', 'total trade', `${P} of GDP`, [/total trade/, /trade (as a )?(share|pct|percent|ratio)/, /trade (to|of|as) gdp/, /trade openness/, /trade intensity/, /trade in goods and services/, /\btrade\b/], { note: 'Total trade is exports plus imports of goods and services.' }],
  ['exp', 'NE.EXP.GNFS.ZS', 'exports of goods and services', `${P} of GDP`, [/\bexports?\b/], {}],
  ['imp', 'NE.IMP.GNFS.ZS', 'imports of goods and services', `${P} of GDP`, [/\bimports?\b/], {}],
  ['cab', 'BN.CAB.XOKA.GD.ZS', 'the current account balance', `${P} of GDP`, [/current account/], {}],
  ['fdi_out', 'BM.KLT.DINV.WD.GD.ZS', 'net outflows of foreign direct investment', `${P} of GDP`, [/(fdi|foreign direct investment).{0,40}outflows?/, /outward (fdi|foreign direct)/, /outflows? of (fdi|foreign direct)/], { b: 15,}],
  ['fdi', 'BX.KLT.DINV.WD.GD.ZS', 'net inflows of foreign direct investment', `${P} of GDP`, [/foreign direct investment/, /\bfdi\b/, /direct investment inflows?/], {}],
  ['remit', 'BX.TRF.PWKR.DT.GD.ZS', 'personal remittances received', `${P} of GDP`, [/remittances?/], {}],
  ['oda', 'DT.ODA.ODAT.GN.ZS', 'net aid received', `${P} of gross national income`, [/\boda\b/, /official development assistance/, /(foreign )?aid received/, /foreign aid/, /aid (dependen\w+|inflows?|receipts?|ratio|share)/, /\b(development|net) aid\b/], {}],
  ['ext_debt', 'DT.DOD.DECT.GN.ZS', 'external debt', `${P} of gross national income`, [/external debt/, /foreign debt/], {}],
  ['tariff', 'TM.TAX.MRCH.WM.AR.ZS', 'the average applied tariff rate', P, [/tariffs?/], {}],

  // Investment, savings, spending
  ['gfcf', 'NE.GDI.FTOT.ZS', 'gross fixed capital formation', `${P} of GDP`, [/gross fixed capital/, /fixed capital formation/, /fixed investment/, /capital (spending|expenditures?)/], { b: 15,}],
  ['gcf', 'NE.GDI.TOTL.ZS', 'gross capital formation', `${P} of GDP`, [/gross capital formation/, /capital formation/, /investment (rate|ratio|share|to gdp|as a share)/, /\binvestment\b.{0,15}\bgdp\b/], {}],
  ['savings', 'NY.GNS.ICTR.ZS', 'gross savings', `${P} of GDP`, [/gross (domestic |national )?savings?/, /national savings?/, /savings? rate/, /saving rate/, /\bsavings?\b/], {}],
  ['gov_cons', 'NE.CON.GOVT.ZS', 'general government final consumption spending', `${P} of GDP`, [/government (final )?consumption/, /public consumption/, /government final/], {}],
  ['hh_cons', 'NE.CON.PRVT.ZS', 'household final consumption spending', `${P} of GDP`, [/household\w* (final )?consumption/, /private consumption/, /consumer spending/, /household spending/, /households? and npishs?/, /^consumption( ratio| share| rate| to gdp)?$/], {}],
  ['tax', 'GC.TAX.TOTL.GD.ZS', 'tax revenue', `${P} of GDP`, [/tax revenues?/, /tax (to|as a share of|of) gdp/, /tax (ratio|burden|take)/, /\btaxes\b/, /\btax\b/], {}],
  ['revenue', 'GC.REV.XGRT.GD.ZS', 'government revenue excluding grants', `${P} of GDP`, [/government revenues?/, /revenues? excluding grants/, /public revenues?/, /\brevenues?\b/], {}],
  ['deficit', 'GC.NLD.TOTL.GD.ZS', 'net lending or borrowing by the government', `${P} of GDP`, [/(fiscal|budget|government) (deficit|balance|surplus)/, /net lending/, /net borrowing/], { note: 'A negative figure means net borrowing.' }],
  ['expense', 'GC.XPN.TOTL.GD.ZS', 'government expense', `${P} of GDP`, [/government (expenses?|expenditures?|spending)/, /public (spending|expenditures?)/, /\bexpenses?\b/, /state spending/], {}],
  ['military', 'MS.MIL.XPND.GD.ZS', 'military spending', `${P} of GDP`, [/military (spending|expenditures?|expenses?|budget)/, /defen[cs]e (spending|expenditures?|budget)/, /arms spending/, /\bmilitary\b/], {}],
  ['health_gov', 'SH.XPD.GHED.GD.ZS', 'government health spending', `${P} of GDP`, [/(government|public|state) (health|healthcare)( care)? (spending|expenditures?)/, /(government|public) spending on health/, /domestic general government health/], { b: 15,}],
  ['health_oop', 'SH.XPD.OOPC.CH.ZS', 'out of pocket health spending', `${P} of current health spending`, [/out of pocket/], { b: 15,}],
  ['health', 'SH.XPD.CHEX.GD.ZS', 'health spending', `${P} of GDP`, [/(health|healthcare)( care)? (spending|expenditures?|expenses?|budget)/, /(spending|expenditures?) on (health|healthcare)/, /current health/], {}],
  ['edu_gov', 'SE.XPD.TOTL.GB.ZS', 'education spending', `${P} of government spending`, [/education.{0,40}(pct|percent) of (total )?government (expenditures?|spending)/, /(share|pct|percent) of government (spending|expenditures?) on education/], { b: 15,}],
  ['edu', 'SE.XPD.TOTL.GD.ZS', 'government spending on education', `${P} of GDP`, [/education (spending|expenditures?|expenses?|budget)/, /(spending|expenditures?) on education/, /government expenditures? on education/], {}],
  ['rnd', 'GB.XPD.RSDV.GD.ZS', 'research and development spending', `${P} of GDP`, [/research and development/, /\br ?(and|&) ?d\b/, /\br d\b/, /research (spending|expenditures?|intensity)/, /innovation spending/], {}],

  // Output structure
  ['va_agri', 'NV.AGR.TOTL.ZS', 'agriculture, forestry and fishing value added', `${P} of GDP`, [/agricultur\w*.{0,30}(value added|share|sector|pct of gdp|percent of gdp|output|contribution|to gdp|of gdp)/, /value added.{0,25}agricultur\w*/, /agricultur\w* gdp/, /^agricultur\w* (ratio|output)$/], {}],
  ['va_manf', 'NV.IND.MANF.ZS', 'manufacturing value added', `${P} of GDP`, [/manufactur\w*.{0,30}(value added|share|sector|pct of gdp|percent of gdp|output|contribution|to gdp|of gdp)/, /value added.{0,25}manufactur\w*/, /manufacturing gdp/, /\bmanufacturing\b/], {}],
  ['va_ind', 'NV.IND.TOTL.ZS', 'industry value added', `${P} of GDP`, [/industr\w*.{0,30}(value added|share|sector|pct of gdp|percent of gdp|output|contribution|to gdp|of gdp)/, /value added.{0,25}industr\w*/, /^industr\w* (ratio|output)$/], {}],
  ['va_srv', 'NV.SRV.TOTL.ZS', 'services value added', `${P} of GDP`, [/(?<!goods and )services?.{0,30}(value added|sector|share of gdp|pct of gdp|percent of gdp|to gdp)/, /value added.{0,25}services?/, /(?<!goods and )services?$/, /^services? (ratio|share|output)$/], {}],

  // Money and finance
  ['rate_real', 'FR.INR.RINR', 'the real interest rate', P, [/real interest rates?/], { b: 15, rateKind: 'wb' }],
  ['rate_lend', 'FR.INR.LEND', 'the lending interest rate', P, [/lending (interest )?rates?/, /loan interest rates?/, /interest rates? on (bank )?loans/, /bank lending rate/, /prime lending/], { b: 15, rateKind: 'wb' }],
  ['rate_dep', 'FR.INR.DPST', 'the deposit interest rate', P, [/deposit (interest )?rates?(?! facility)/, /interest rates? on (savings|deposits)/, /interest on deposits/, /savings account (interest )?rate/], { b: 15, rateKind: 'wb' }],
  ['npl', 'FB.AST.NPER.ZS', 'bank non performing loans', `${P} of total gross loans`, [/non ?performing (loans?|rate|ratio)/, /\bnpls?\b/, /bad loans/], {}],
  ['credit_banks', 'FD.AST.PRVT.GD.ZS', 'domestic credit to the private sector by banks', `${P} of GDP`, [/credit to (the )?private sector by banks/, /bank credit to (the )?private sector/, /private credit by (deposit money )?banks/], { b: 15,}],
  ['credit', 'FS.AST.PRVT.GD.ZS', 'domestic credit to the private sector', `${P} of GDP`, [/credit to (the )?private sector/, /private (sector )?credit/, /domestic credit/, /bank credit/, /credit depth/, /financial (depth|deepening)/, /^credit( ratio| share| to gdp)?$/], {}],
  ['money', 'FM.LBL.BMNY.GD.ZS', 'broad money', `${P} of GDP`, [/broad money/, /money supply/, /\bm2\b/], {}],
  ['debt_ext_none', 'GC.DOD.TOTL.GD.ZS', 'central government debt', `${P} of GDP`, [/(central )?government debt/, /debt (to|as a share of|pct of|percent of|of) gdp/, /public debt/, /national debt/, /sovereign debt/, /debt gdp/, /\bdebt\b/, /\bborrowing\b/], {}],

  // People and living standards
  ['gini', 'SI.POV.GINI', 'the Gini index', 'points on a scale from 0 to 100 (not a percent)', [/\bgini\b/, /income inequality/, /inequality index/], { unitless: true }],
  ['inc_low', 'SI.DST.FRST.20', 'the income share held by the poorest 20 percent', P, [/income share.{0,30}(lowest|poorest|bottom) (20|quintile)/, /(poorest|bottom|lowest) (20|fifth|quintile).{0,20}income/], {}],
  ['inc_high', 'SI.DST.10TH.10', 'the income share held by the richest 10 percent', P, [/income share.{0,30}(highest|richest|top) (10|decile)/, /(richest|top|highest) (10|tenth|decile).{0,20}income/], {}],
  ['poverty_nat', 'SI.POV.NAHC', 'the poverty rate at national poverty lines', `${P} of the population`, [/\bnational poverty (lines?|rate|headcount)/, /poverty.{0,30}\bnational (poverty )?lines?/, /\bnational.{0,15}poverty/], { b: 15,}],
  ['poverty', 'SI.POV.DDAY', 'the poverty rate at the international poverty line of 3 dollars a day', `${P} of the population`, [/\bpoverty\b/, /extreme poverty/, /(living|live) (on|below) .{0,25}a day/, /international poverty line/], { note: 'This uses the World Bank international poverty line of 3 dollars a day at 2021 prices.' }],
  ['literacy', 'SE.ADT.LITR.ZS', 'the adult literacy rate', `${P} of people aged 15 and over`, [/literacy/, /literate/], {}],
  ['enr_ter', 'SE.TER.ENRR', 'tertiary school enrolment', `${P} gross`, [/tertiary.{0,30}enrol\w*/, /enrol\w*.{0,30}tertiary/, /(college|university|higher education) (enrol\w*|attendance)/, /enrol\w*.{0,30}(college|university|higher education)/], { note: 'Gross enrolment can be above 100 percent because it counts pupils of all ages.' }],
  ['enr_pri_net', 'SE.PRM.NENR', 'net primary school enrolment', `${P} net`, [/net.{0,25}primary.{0,25}enrol\w*/, /primary.{0,25}net enrol\w*/, /net primary/], { b: 15,}],
  ['enr_sec_net', 'SE.SEC.NENR', 'net secondary school enrolment', `${P} net`, [/net.{0,25}secondary.{0,25}enrol\w*/, /secondary.{0,25}net enrol\w*/, /net secondary/], { b: 15,}],
  ['enr_pri', 'SE.PRM.ENRR', 'primary school enrolment', `${P} gross`, [/primary.{0,30}enrol\w*/, /enrol\w*.{0,30}primary/, /primary school (attendance)/], { note: 'Gross enrolment can be above 100 percent because it counts pupils of all ages.' }],
  ['enr_sec', 'SE.SEC.ENRR', 'secondary school enrolment', `${P} gross`, [/secondary.{0,30}enrol\w*/, /enrol\w*.{0,30}secondary/, /high school enrol\w*/], { note: 'Gross enrolment can be above 100 percent because it counts pupils of all ages.' }],
  ['enr_pre', 'SE.PRE.ENRR', 'preprimary school enrolment', `${P} gross`, [/pre ?primary.{0,30}enrol\w*/, /enrol\w*.{0,30}pre ?primary/, /(pre ?school|kindergarten|nursery).{0,30}enrol\w*/, /enrol\w*.{0,30}(pre ?school|kindergarten|nursery)/], { b: 15, note: 'Gross enrolment can be above 100 percent because it counts pupils of all ages.' }],
  ['enr_any', 'SE.PRM.ENRR', 'primary school enrolment', `${P} gross`, [/school enrol\w*/, /\benrol\w* (rate|ratio)\b/, /\benrol\w*/], { loose: true, note: 'No school level was named, so primary school is given. Gross enrolment can be above 100 percent because it counts pupils of all ages.' }],
  ['pri_done', 'SE.PRM.CMPT.ZS', 'the primary school completion rate', `${P} of the relevant age group`, [/primary (school )?completion/, /completion rate/], {}],
  ['out_school', 'SE.PRM.UNER.ZS', 'children out of school', `${P} of primary school age children`, [/out of school/], {}],
  ['elec', 'EG.ELC.ACCS.ZS', 'access to electricity', `${P} of the population`, [/access to electricity/, /electricity access/, /electrification/, /population with electricity/, /\belectricity\b/], {}],
  ['internet', 'IT.NET.USER.ZS', 'internet users', `${P} of the population`, [/internet (users?|use|penetration|access|usage)/, /individuals using the internet/, /online population/, /people online/, /\binternet\b/], {}],
  ['broadband', 'IT.NET.BBND.P2', 'fixed broadband subscriptions', 'per 100 people (not a percent)', [/broadband/], { unitless: true }],
  ['mobile', 'IT.CEL.SETS.P2', 'mobile cellular subscriptions', 'per 100 people (not a percent, and it can pass 100)', [/mobile (cellular )?(subscriptions?|phones?|penetration|cellular|subscribers)/, /cell(ular)? (phone )?(subscriptions?|subscribers)/, /cellphones?/, /\bmobile\b/], { unitless: true }],
  ['renew', 'EG.FEC.RNEW.ZS', 'the renewable energy share', `${P} of final energy consumption`, [/renewables?/, /renewable (energy|share)/, /clean energy share/], {}],
  ['forest', 'AG.LND.FRST.ZS', 'forest area', `${P} of land area`, [/forest\w*/, /tree cover/], {}],
  ['agri_land', 'AG.LND.AGRI.ZS', 'agricultural land', `${P} of land area`, [/agricultural land/, /farmland/], {}],
  ['arable', 'AG.LND.ARBL.ZS', 'arable land', `${P} of land area`, [/arable/, /cropland/], {}],
  ['urban_pop', 'SP.URB.TOTL.IN.ZS', 'the urban population share', `${P} of the total population`, [/urban population/, /urban(isation|ization) rate/, /\burban(isation|ization)?\b/, /share of (the )?population (living )?in (urban|cities)/, /population (living )?in (cities|urban)/], {}],
  ['rural_pop', 'SP.RUR.TOTL.ZS', 'the rural population share', `${P} of the total population`, [/rural population/, /\brural\b/], {}],
  ['pop65', 'SP.POP.65UP.TO.ZS', 'the population aged 65 and over', `${P} of the total population`, [/(population|people|share) (aged|ages|over|above|of people over)? ?65/, /aged 65/, /elderly (population|share)/, /share of (the )?(elderly|old)/, /65 and (above|over)/, /ageing population|aging population/, /old age (share|population|people)/, /\b(elderly|seniors|pensioners|older (people|population|adults))\b/, /(over|above) 65/], {}],
  ['pop014', 'SP.POP.0014.TO.ZS', 'the population aged 0 to 14', `${P} of the total population`, [/(population|people|share) (aged|ages|under)? ?0 14/, /aged 0 14/, /(under|below) 15/, /children (share|as a share)/, /child(ren)? population/], {}],
  ['pop1564', 'SP.POP.1564.TO.ZS', 'the population aged 15 to 64', `${P} of the total population`, [/(population|people|share) (aged|ages)? ?15 64/, /working age population/, /aged 15 64/, /\bworking age\b/], {}],
  ['hiv', 'SH.DYN.AIDS.ZS', 'HIV prevalence', `${P} of people aged 15 to 49`, [/\bhiv\b/, /\baids\b/], {}],
  ['undernour', 'SN.ITK.DEFC.ZS', 'undernourishment', `${P} of the population`, [/undernourish\w*/, /\bhunger\b/, /malnutrition/], {}],
  ['stunting', 'SH.STA.STNT.ZS', 'stunting in children under 5', `${P} of children`, [/stunting/], {}],
  ['water', 'SH.H2O.BASW.ZS', 'people using at least basic drinking water', `${P} of the population`, [/drinking water/, /(safe|clean|basic) water/, /access to water/], {}],
  ['sanit', 'SH.STA.BASS.ZS', 'people using at least basic sanitation', `${P} of the population`, [/sanitation/], {}],
  ['slums', 'EN.POP.SLUM.UR.ZS', 'the population living in slums', `${P} of the urban population`, [/\bslums?\b/], {}],
  ['women_parl', 'SG.GEN.PARL.ZS', 'seats held by women in national parliaments', P, [/(women|female).{0,30}parliament/, /parliament.{0,30}(women|female)/], {}],
  ['contra', 'SP.DYN.CONU.ZS', 'contraceptive use', `${P} of married women aged 15 to 49`, [/contracepti\w*/], {}],
];

// Rows whose name is a plural, so the sentence says "were".
const PLURAL = new Set(["emp_wage","exp_high","exp","imp","fdi_out","fdi","remit","savings","npl","internet","broadband","mobile","out_school","water","sanit","women_parl"]);
export const SERIES = T.map(([id, code, name, unit, pats, extra]) => ({ id, code, name, unit, pats, ...extra, ...(PLURAL.has(id) ? { pl: true } : {}) }));
export const BY_CODE = new Map([...SERIES].reverse().map((s) => [s.code, s]));
// The most asked first; every other series of the table follows, so an answer rarely waits for the World Bank.
export const WARM_FIRST = ['SL.UEM.TOTL.ZS', 'FP.CPI.TOTL.ZG', 'NY.GDP.MKTP.KD.ZG', 'GC.DOD.TOTL.GD.ZS', 'NE.TRD.GNFS.ZS', 'NY.GDP.PCAP.KD.ZG', 'SL.UEM.1524.ZS', 'SP.POP.GROW', 'BN.CAB.XOKA.GD.ZS', 'NE.EXP.GNFS.ZS', 'NE.IMP.GNFS.ZS', 'SL.TLF.CACT.ZS', 'MS.MIL.XPND.GD.ZS', 'SH.XPD.CHEX.GD.ZS', 'NY.GDP.DEFL.KD.ZG', 'BX.KLT.DINV.WD.GD.ZS'];
export const WARM = [...new Set([...WARM_FIRST, ...SERIES.map((s) => s.code)])];

// Lower case, signs become spaces, "%" becomes "pct".
export function flat(s) {
  return ' ' + String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/%/g, ' pct ').replace(/&/g, ' and ').replace(/\bu\.s\./g, 'us').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}
const clean = (s) => flat(s).trim();
// Loose everyday wording turned into the words the table knows, before the patterns see it.
const SAME = [
  [/\b(spend|spends|outlays?|outgoings?)\b/g, 'spending'],
  [/\b(share|pct|percent|percentage|proportion|fraction|ratio) of (the )?(whole |total |entire |national )?(economy|economic output|national output|national income)\b/g, '$1 of gdp'],
  [/\b(relative|compared) to (the )?(size of the )?(economy|economic output|national output)\b/g, 'to gdp'],
  [/\b(defen[cs]e|military|arms) burden\b/g, 'military spending'],
  [/\baccess to (electric )?power\b/g, 'access to electricity'],
  [/\bforeign investment\b/g, 'foreign direct investment'],
  [/\bper (head|person|inhabitant|resident)\b/g, 'per capita'],
  [/\bfarm(s|ing)?\b/g, 'agriculture'],
  [/\bfactor(y|ies)\b/g, 'manufacturing'],
  [/\bschool(s|ing)? spending\b/g, 'education spending'],
  [/\bin work\b/g, 'employment rate'],
  [/\bagri\b/g, 'agriculture'],
  [/\bgovt\b/g, 'government'],
];
export function prep(text) {
  let t = clean(text);
  for (const [rx, to] of SAME) t = t.replace(rx, to);
  return t;
}

// Best series for a text, or null. The longest matched stretch wins; the earlier table row wins a tie.
export function pickDetail(text) {
  const t = prep(text);
  if (!t) return null;
  let best = null, bestLen = 0, hit = '';
  for (const s of SERIES) {
    for (const rx of s.pats) {
      const m = t.match(rx);
      if (m && m[0].length + (s.b || 0) > bestLen) { best = s; bestLen = m[0].length + (s.b || 0); hit = m[0]; }
    }
  }
  return best ? { S: best, hit } : null;
}
export function pickSeries(text) { const d = pickDetail(text); return d ? d.S : null; }

// A World Bank code typed in the text, such as NE.TRD.GNFS.ZS.
export function codeIn(text) {
  const m = String(text || '').match(/\b([A-Za-z]{2,3}\.[A-Za-z0-9]{2,6}(?:\.[A-Za-z0-9]{1,8}){0,4})\b/);
  if (!m) return null;
  const c = m[1].toUpperCase();
  return /^[A-Z]{2,3}\.[A-Z0-9]{2,6}(\.[A-Z0-9]{1,8}){0,4}$/.test(c) ? c : null;
}

// Words that say the person means work and jobs without naming a series.
export const JOBS_RX = /unemploy|jobless|\bjobs?\b|employ|\bwork\w*|labou?r|out of work/;
// Subjects about work that the unemployment rate does not answer.
export const NOT_JOBS_RX = /\bwages?\b|salar|earnings|\bpay\b|productiv|hours|growth|strikes?|union|pension|accident|injur/;
// Central bank and market rates, handed to the published rates engine.
export const CENTRAL_BANK_RX = /central bank|policy (interest )?rates?|refinanc|\brepo\b|reverse repo|\bbank rate\b|discount rate|deposit facility|marginal lending|federal funds|fed funds|\bfomc\b|\bsofr\b|euribor|\bsonia\b|\blibor\b|\bestr\b|overnight (rate|lending)|\becb\b|bank of (england|canada)|\bboe\b|riksbank|selic|\bfed\b|treasury|t bills?|bond yields?|government bond|mortgage rates?|prime rate|base rate|benchmark rate|key (interest )?rate|main refi/;
export const GENERIC_INTEREST_RX = /interest rates?\b/;
// Subjects that are real but not a percent, for the plain refusal.
export const NOT_PERCENT_RX = /\bgdp\b|\bgni\b|\bgnp\b|population|interest rate|exchange rate|life expectancy|fertility|mortality|per capita|emissions|co2|price of|stock|inequality|happiness|rank/;
export const SAMPLE = 'the unemployment rate, consumer price inflation, real GDP growth, total trade as a share of GDP and government debt as a share of GDP';
