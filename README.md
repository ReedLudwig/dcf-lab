# DCF Lab

A free website for checking a stock story against the market. It's plain HTML and JavaScript with no build step, hosted on GitHub Pages. Prices are kept fresh by a standard-library Python job running on GitHub Actions. It's for research and discussion only, not investment advice.

**Privacy:** spreadsheets dropped into the site are read inside the visitor's browser and never uploaded. Only the numbers read from them are kept, in that browser's local storage. A shared link carries those numbers in the part after `#`, which browsers don't send to the server.

## The three tabs

**1. Odds (test a DCF).** Drop in a DCF as Excel or CSV.
- The page finds the key inputs:
  - starting revenue or free cash flow;
  - growth by year;
  - free cash flow margin;
  - discount rate;
  - terminal growth;
  - diluted shares;
  - net debt;
  - bear/bull cases, if the sheet has them (Bear/Base/Bull columns, or sheets with those names).
- Cells can state their own unit (`$1.1B`, `610M`). Year headers can be `2026E`, `FY26E`, plain years or dates. Anything the page has to assume is listed under "What we read from your file".
- It reruns the DCF 5,000 times. The same inputs always give the same odds. Each run moves growth, margin, discount rate and terminal growth. The analyst's bear and bull cases are the 10th and 90th percentiles, so about 8 in 10 runs stay inside their own range.
- It shows how often the stock comes out worth more than the live price, and the growth today's price implies.
- **Reality check.** It compares the sheet's inputs with what the company reports:
  - shares;
  - net debt;
  - trailing free cash flow, as reported (after interest) and before after-tax interest, which is what most DCFs forecast;
  - past revenue growth;
  - the discount rate against a market-based rate (10-year Treasury + 5% equity premium). That rate is for shareholders' money, so a company with cheap debt can fairly sit a point or so below it;
  - terminal growth.
- Stale shares or net debt can be fixed with one click. If Yahoo's debt figure is much older than its cash figure, the page says so and offers no fix.
- Every number it read is shown with the cell it came from, and you can edit any of them.
- The research tool's Excel files include a `DCF_Lab` sheet the page reads exactly. Its PDFs include the same odds and an "Open in DCF Lab" link.
- "Copy a link to these results" puts the numbers in the URL.

**2. Allocation (your holdings).** Type holdings (shares or dollars) or paste a list such as `UNP 120` or `BA $15000`. Using live prices and two years of daily adjusted closes, it shows:
- where the money is, by stock and by sector;
- how today's mix did over two years against SPY;
- your stocks in each sector against that sector's fund (tech vs XLK, industrials vs XLI, and so on);
- a correlation table: which stocks move together;
- each stock's share of the portfolio's swings;
- an equal-risk (risk-parity) split.

"Copy a link to this plan" puts the holdings in the URL.

**3. Market check (no DCF needed).** For any covered ticker it shows:
- trailing-12-month free cash flow as a share of market value, against the sector median;
- a reverse DCF: the yearly cash-flow growth over 10 years that today's price needs at a market-based required return (free cash flow plus after-tax interest against enterprise value; for financial companies, free cash flow against market value), against the company's revenue and FCF growth over up to the last 3 years;
- volatility, beta and biggest drop;
- a two-year chart against SPY and the sector fund;
- the balance sheet;
- plain-English bullets like the research PDF's.

Every tab shows when its prices are from. During market hours it warns if they are more than 90 minutes old. A stock whose price didn't update shows its own age.

## How prices stay fresh

`.github/workflows/prices.yml` runs `scripts/fetch_prices.py` about every 30 minutes on weekdays from 13:00 to 21:30 UTC. That window covers 9:30-16:00 New York time in both summer and winter. The script skips runs outside the session and on NYSE holidays (worked out by rule, plus a check that SPY actually traded today). GitHub drops many scheduled runs (at a plain "every 30 minutes" it ran about twice a day), so the schedule uses off-peak minutes (:07 and :37) and mainly starts the day. After each run a second job waits until about 30 minutes after the run began, then starts the workflow again, but only if the market is still open and no newer run is already going. A run that finds prices published less than 12 minutes ago does nothing. Tickers with no new price for 2+ market closes (usually bought out) are listed under `stopped_trading` in `data/status.json`, so they can be removed from `tickers.txt` and `sectors.json`.

Each run:
1. **Prices.** Gets current prices for every ticker, the 10-year Treasury yield (`^TNX`) and any FX rates needed, 20 per request from Yahoo's public chart endpoint. After 3 refused batches it stops and publishes nothing, so the last published data stays up.
2. **History.** Within a 12-minute budget from the start of the run, it extends each stock's two years of daily adjusted closes up to the latest market close. That date comes from SPY's own history, so holidays and late bars don't mislabel anything.
3. **Financials (weekly per company).** Free cash flow, revenue, debt, cash, shares, interest expense and market value. It logs how many market values arrived.
4. **Carry-over.** Anything not finished waits for the next run.
5. **Publish.** Writes `data/*.json` and `data/history/*.json`, then publishes the site to Pages.

The data lives in the Actions cache between runs, with the published site as a backup copy, so the job never commits. Because of that, `.github/workflows/keepalive.yml` commits the date once a month. Otherwise GitHub would pause the schedule after 60 days without repository activity.

Yahoo data problems it handles:
- **Foreign-currency financials** are converted to US dollars at the current FX rate. If a rate is missing, the last good one is used for up to 30 days. A missing price keeps the last one with its timestamp.
- **Split-adjusted share counts.** Share counts reported before a split are adjusted using the split dates in the price history. Only clean ratios count (2:1, 3:2, 8:1, 1:10...); Yahoo lists spin-offs as odd "splits" like 1061:1000, and those are ignored.
- **Share counts that don't fit Yahoo's market value** (new issuance, Berkshire's class-A count) are rebuilt as market value ÷ price. A market value more than 4 months old is never used.
- **Share classes** (GOOG/GOOGL, FOX/FOXA) get one combined company value, but only when their financials match.
- **No market value from Yahoo.** The last one is kept for up to 4 months. After that, the page says the value comes from the reported share count, impossible counts are left out, and those counts aren't offered as one-click fixes.
- **Bad price days.** Zero-volume placeholder days and the thin first days of new listings are dropped.
- **Delistings.** If a history suddenly gets much shorter, the cached one is kept.

## One-time setup

1. Create a **public** repository on GitHub, for example `dcf-lab`. The site will be at `https://<user>.github.io/dcf-lab/`.
2. Push this folder to it.
3. **Settings → Pages → Source: GitHub Actions.** The run that started when you pushed fails until this is set; that's expected.
4. **Actions → prices → Run workflow.** The first run fills in the data. A full first pass of ~1,000 stocks can take two or three runs because of the 12-minute budget.

Everything on the site is public, including the price data. Uploaded spreadsheets never are.

## Add a ticker

1. Add the Yahoo symbol to `tickers.txt`, one per line. Class shares use a dash: `BRK-B`.
2. Add a line to `sectors.json`: `"XYZ": {"sector": "Industrials", "name": "XYZ Corp"}`. Use one of the 11 GICS sector names so it gets a sector fund and a sector median.
3. Commit and push. The next run picks it up (history right away, financials within the run's budget).

To rebuild the whole list from the latest Russell 1000 (iShares IWB holdings) and S&P 500, run `python scripts/build_tickers.py`, then commit `tickers.txt` and `sectors.json`.

## Run it on your own computer

```
python scripts/preview.py
```

Then open http://localhost:8790. The pages come from this folder and the data comes from the live site. To test the data job itself, run it into a separate folder:

```
python scripts/fetch_prices.py --force --tickers SPY,XLI,UNP,DY,BA --data-dir test_data
```

`--force` runs even when the market is closed. `preview.py --local` shows this folder's own `data/` instead of the live data.

## Tests

```
python -m unittest discover tests
```

checks the data job offline. For the DCF engine and the spreadsheet reader, start `preview.py` and open http://localhost:8790/tests/.

## Files

| File | What it is |
|---|---|
| `index.html`, `css/style.css`, `js/*.js` | The site. `dcf.js` is the DCF and Monte Carlo engine; `parse.js` reads spreadsheets (SheetJS 0.20.3 from its own CDN, checked by hash); `odds.js`, `alloc.js`, `market.js` are the tabs |
| `scripts/fetch_prices.py` | The data job (standard library only) |
| `scripts/yahoo.py`, `scripts/marketclock.py` | Yahoo client; US Eastern time, DST and NYSE holidays without tzdata |
| `scripts/build_tickers.py` | Rebuilds `tickers.txt` and `sectors.json` |
| `scripts/preview.py` | Local preview with the live data |
| `tests/` | Tests for the data job (Python) and the page's maths and reader (browser) |
| `samples/` | Sample DCFs for the "Try a sample" button |
| `.github/workflows/` | `prices.yml` (aims for every 30 min) and `keepalive.yml` (monthly) |
