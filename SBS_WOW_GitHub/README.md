# Schools+ Week over Week dashboard

Week over week dashboard for School Based Services (Schools+), Care Options for Kids
Therapy+. It runs on the same engine as the Therapy WOW dashboard: one parser, one
page, a budget layer, a Day view and a location report. `lob.json` says which line
of business a build is for; this repo is `{ "lob": "sbs" }`.

## What's in this repo

```
index.html                     the dashboard (built from src/, do not edit by hand)
lob.json                       { "lob": "sbs" }: School Based Services, measured in hours
assets/                        COFK logo and favicon (also inlined in the page)
data/baseline.bin              built-in data: the SLDR run 12/24/2026, condensed and gzipped
data/budget.json               FY2026 and FY2027 SBS budgets plus the finance P&L actuals
netlify.toml, package.json     Netlify settings; one dependency, @netlify/blobs
netlify/functions/imports.mjs  /api/imports: shared uploads (store "sbs-wow2")
netlify/functions/targets.mjs  /api/targets: shared targets and burden rates
src/dashboard.html             page source (shared with the Therapy dashboard)
tools/sldr-core.cjs            the report parser, used by the page and the tools
tools/build.mjs                src + parser -> index.html (and the SBS wording)
tools/condense_sldr.mjs        rebuilds data/baseline.bin from a new report
tools/extract_budget_sbs.py    rebuilds data/budget.json from the budget and P&L files
```

## Setting it up

**GitHub route (recommended).** Upload everything in this folder to the repo's top
level, keeping the folders (`netlify/functions`, `data`, `assets`, `src`, `tools`).
Drag folders in as folders. In Netlify, connect the site to the repo: build command
blank, publish directory `.`, functions directory `netlify/functions` (netlify.toml
sets all three).

**Check it.** The badge at the top says **Shared**, and these open in a browser:
`/api/targets` shows JSON or `null`, `/data/budget.json` starts with `{"v":1`.
If the badge says "This browser", the `netlify` folder or `netlify.toml` did not
make it into the repo.

**Moving from the old SBS dashboard.** The old repo had its functions flattened
into the top folder, and `package.json` had been replaced by the Netlify library's
own, so its functions could not deploy. Replace the whole repo with this one.
Uploads and targets saved by the old page use a different format, so this page keeps
its own store (`sbs-wow2`): re-upload the latest SLDR once and check Targets.

## Weekly use

Download the Service Line Detail Report and drop it (CSV, or the ZIP it downloads
as) on **Upload SLDR**. Only totals leave the browser: school names are used only to
count active schools, and no student data is stored. The newest upload owns every
week it covers. Use one report from January to date for exact months and days.

## How the numbers are defined

- **Hours** = billed and held hours (Billable Status). For schools this includes
  scheduled and non-clinical time the school is billed for (paraprofessional
  classroom hours are mostly "Non-Clinical"). Unbilled segments count only if
  Unbilled is ticked. Missed hours are held out and shown as the missed rate.
- **Revenue** = Expected Amount. It ties to the finance P&L: Jan to Oct 2026
  $4,378,303 in the report against $4,377,158 in the P&L.
- **Service code** = the Service Code column. Codes retired on 5/1/26 are merged:
  CMA into BI, LBA into RBTL, PSY into BIL. **Service group** rolls the codes up:
  Paraprofessional (QP); Behavior (BI, BIL, RBT, RBTL, BCBA); Speech (SLP, SLPA);
  OT and PT; Nursing (RN, CNA); Education and psych (SpET, SPSY, SC).
- **Finance categories**: SBS Therapist = SLP, OT and PT; SBS Support Staff =
  every other code. This is how the P&L and the 2027 budget split SBS (Jan to Oct
  2026, the Therapist codes come to $1,160,240 against $1,161,556 in the P&L).
- **State** = the client team (IDSC - Idaho is Idaho). **District** = Payer.
  **Active schools** = distinct clients (in SBS the client is the school).
- **Labor burden** defaults: taxes and benefits 16%, PTO 2.5% of base pay, from the
  P&L (Jan to Oct 2026: 16.0% and 2.6%). Editable in Targets. Break-even margin
  29%, productivity band 25 to 35 hours a week, minimum 40 hours to rate a clinician.
- Training and orientation pay lines count as non-billable pay, never hours.

## Budget

```bash
pip install openpyxl pyxlsb
python3 tools/extract_budget_sbs.py 2026_Budget_SBS_v4_1.xlsb \
  2027_SBS_Internal_Budget_vFinal_Operator_Copy.xlsx SBS_PnL_Oct-26.xlsx
```

- **FY2026** (2026_Budget_SBS_v4_1.xlsb): 149,403 hours, $7,763,979 revenue,
  $2,083,854 gross profit. Monthly; no SG&A, EBITDA or clinicians.
- **FY2027** (final operator budget, SBS P&L tab): 194,477 hours, $10,758,700
  revenue, $3,379,091 gross profit (31.4%), $1,564,907 SG&A, $1,814,184 4-Wall
  EBITDA; Therapist $2.11M and Support Staff $8.65M; clinicians 107 to 273.
- **Actuals** (SBS_PnL_Oct-26.xlsx): monthly revenue and cost of sales by category,
  gross profit, SG&A and 4-Wall EBITDA, Sep 2025 to Oct 2026. Re-run the script with
  each new month's P&L export.

The SBS budgets are set for all of SBS, not by state or service, so the budget
compares only with no location or service filter on. Under a state filter the page
says so instead of comparing. Weekly and daily budget spread each month over its
weekdays.

### Budget section

- **Budget pacing**: full-year budget, budget to date, actual to date, variance, %
  of the year reached and full-year pace. SG&A and 4-Wall EBITDA show the P&L
  actuals for closed months against the budget for the same months.
- **Monthly actual vs budget**: hours, revenue, margin, clinicians, hours per
  clinician.
- **Revenue variance, volume vs rate**: each month's gap split into hours and
  revenue per hour.
- **Budget P&L** (FY2027): Therapist and Support Staff, with SG&A and EBITDA for
  all of SBS.
- **Finance P&L vs budget**: closed months from the P&L against budget, with a
  tie-out of this report's revenue against the P&L.
- **SBS Therapist vs Support Staff**: year to date by finance category against the
  FY2027 split.
- **Year to date by state**: each state's hours, revenue, share, rate, margin and
  run rate; the total carries the budget and the lift needed to the next budget
  month.

## Location report (PDF)

**Location report** builds a print-ready report from the page's dates, view and
filters: the company, the company plus each state, or one state. The company pages
carry the budget, the finance P&L and the state table; each state gets one page
(KPIs, weekly hours, weekly revenue, missed hours rate, its districts). States with
no activity in the period are listed on the cover and skipped. Click **Save as PDF
/ Print** in the report.

## Week ending and Day views

**View by** switches between week ending totals and exact dates (presets 7, 14,
30, 90 days and year to date). Day view compares the selected dates with the same
number of days just before.

## Changing the dashboard

Edit `src/dashboard.html` or `tools/sldr-core.cjs`, then `node tools/build.mjs`.
The same source builds the Therapy dashboard with `{ "lob": "therapy" }`; anything
that applies to only one line of business is switched on `SBS`. To rebuild the
built-in data from a new report: `node tools/condense_sldr.mjs <report.csv or .zip>`.

## Optional: require a key to save

Set an environment variable `WRITE_KEY` on the Netlify site. Uploads and target
changes then ask for that key once per browser.
