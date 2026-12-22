"""DCF Lab data job (standard library only).

GitHub Actions runs this about every 30 minutes on weekdays during US market
hours. Each run:
  1. fetches current prices for every ticker in tickers.txt plus the 10-year
     Treasury yield (^TNX) and the FX rates it needs, 20 symbols per batch;
  2. within a 12-minute budget (counted from the start of the run) extends each
     stock's two years of daily adjusted closes up to the latest market close,
     taking that date from SPY's history;
  3. once a week per company, refreshes reported free cash flow, revenue, debt,
     cash, shares, interest expense and market value;
  4. leaves anything unfinished for the next run;
  5. writes the JSON files the page reads (data/*.json, data/history/*.json).
After 3 refused batches it stops and publishes nothing, so the last published
data stays up.

Usage:
  python scripts/fetch_prices.py                 # normal scheduled run
  python scripts/fetch_prices.py --force         # run even if the market is closed
  python scripts/fetch_prices.py --tickers SPY,AAPL,CP --data-dir test_data --force
  python scripts/fetch_prices.py --seed-from https://you.github.io/dcf-lab/
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import json
import math
import os
import re
import statistics
import sys
import threading
import time
import urllib.request
from fractions import Fraction
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import marketclock as mc  # noqa: E402
from yahoo import Yahoo, Refused, _num  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BUDGET_S = 12 * 60          # history + fundamentals work must start within this
WORKERS = 4                 # parallel Yahoo requests (kept low to stay polite)
BATCH = 20                  # symbols per price batch (spark's limit) / tasks per batch
MAX_REFUSED = 3
FUND_EVERY_S = 7 * 86400    # financials refresh weekly
MCAP_MAX_AGE_S = 122 * 86400  # never use a market value more than ~4 months old
FX_MAX_AGE_S = 30 * 86400
ERP = 0.05                  # equity risk premium used for the market-based rate
HIST_DAYS = 2 * 365 + 7
THIN_FIRST_DAYS = 5         # trading days dropped after a new listing
SHRINK_GUARD = 0.8          # a refetched history shorter than 80% of the cache is ignored
SHARE_MISMATCH = 0.10       # reported shares vs market value / price

FUND_TYPES = [
    "trailingFreeCashFlow", "annualFreeCashFlow",
    "trailingOperatingRevenue", "annualOperatingRevenue",
    "trailingTotalRevenue", "annualTotalRevenue",
    "quarterlyTotalDebt", "annualTotalDebt",
    "quarterlyCashCashEquivalentsAndShortTermInvestments",
    "annualCashCashEquivalentsAndShortTermInvestments",
    "quarterlyCashAndCashEquivalents",
    "quarterlyOrdinarySharesNumber", "annualOrdinarySharesNumber",
    "trailingInterestExpense", "annualInterestExpense",
]


# --------------------------------------------------------------------------- utils
def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return default


def write_json(path, obj, pretty=False):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        if pretty:
            json.dump(obj, f, indent=1, ensure_ascii=False, allow_nan=False)
        else:
            json.dump(obj, f, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    for attempt in range(10):  # Windows/OneDrive can hold a just-written file briefly
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.3)


def clean(x, digits=6):
    """Round floats for JSON; NaN/inf become None (JSON has no NaN)."""
    if isinstance(x, float):
        if not math.isfinite(x):
            return None
        return float(f"{x:.{digits}g}")
    if isinstance(x, dict):
        return {k: clean(v, digits) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v, digits) for v in x]
    return x


def read_tickers(path):
    out = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        t = line.split("#", 1)[0].strip().upper()
        if t and t not in out:
            out.append(t)
    return out


def _et_day(epoch):
    """New York calendar day of a timestamp, '' when there is none."""
    if not epoch:
        return ""
    return mc.now_eastern(dt.datetime.fromtimestamp(epoch, dt.timezone.utc)).date().isoformat()


def hist_name(t):
    return re.sub(r"[^A-Z0-9\-]", "_", t.upper()) + ".json"


class Stop(Exception):
    """Too many refused batches."""


class Refusals:
    def __init__(self, limit):
        self.limit, self.count, self.lock = limit, 0, threading.Lock()
        self.notes = []

    def add(self, what):
        with self.lock:
            self.count += 1
            self.notes.append(what)
            log(f"REFUSED batch #{self.count}: {what}")
            if self.count >= self.limit:
                raise Stop(f"{self.count} refused batches")

    @property
    def stopped(self):
        return self.count >= self.limit


# --------------------------------------------------------------------------- seeding
def seed_from(url, data_dir, tickers):
    """First run / lost cache: copy the currently published data back down."""
    if (data_dir / "prices.json").exists() or not url:
        return
    base = url.rstrip("/") + "/data/"
    log(f"No local data; seeding from {base}")

    def grab(rel):
        try:
            req = urllib.request.Request(base + rel, headers={"User-Agent": "DCF Lab data job"})
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read()
            json.loads(body)  # only keep valid JSON
            p = data_dir / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(body)
            return True
        except Exception:
            return False

    got = sum(grab(f) for f in ["prices.json", "fundamentals.json", "state.json", "raw_fund.json", "stats.json"])
    with cf.ThreadPoolExecutor(8) as ex:
        got += sum(ex.map(lambda t: grab("history/" + hist_name(t)), tickers))
    log(f"Seeded {got} files from the published site")


# --------------------------------------------------------------------------- step 1: prices
def fetch_prices(y, tickers, fx_needed, state, refusals, prices_old):
    """Current prices; a missing price keeps the last one with its own timestamp."""
    syms = list(tickers) + ["^TNX"] + [f"{c}=X" for c in sorted(fx_needed)]
    got = {}
    for i in range(0, len(syms), BATCH):
        batch = syms[i:i + BATCH]
        try:
            got.update(y.spark(batch))
        except Refused as e:
            refusals.add(f"prices {batch[0]}..: {e}")
    prices = dict(prices_old.get("prices") or {})
    fresh = 0
    for t in tickers:
        if t in got:
            prices[t] = got[t]
            fresh += 1
    tnx = prices_old.get("tnx")
    if "^TNX" in got:
        tnx = {"y": got["^TNX"]["p"], "t": got["^TNX"]["t"]}  # ^TNX quotes the yield in percent
    fx = state.setdefault("fx", {"USD": {"rate": 1.0, "t": int(time.time())}})
    for c in fx_needed:
        q = got.get(f"{c}=X")
        if q and q["p"] > 0:
            fx[c] = {"rate": 1.0 / q["p"], "t": q["t"]}  # "CAD=X" is CAD per USD
    return prices, tnx, fresh


def fx_rate(state, cur, now):
    """USD per unit of `cur`; the last good rate is used for up to 30 days."""
    if not cur or cur == "USD":
        return 1.0, None
    sub = 1.0
    if cur in ("GBp", "GBX", "ZAc", "ILA"):  # quotes in pence / cents
        cur, sub = {"GBp": "GBP", "GBX": "GBP", "ZAc": "ZAR", "ILA": "ILS"}[cur], 0.01
    r = (state.get("fx") or {}).get(cur)
    if not r or r.get("rate") is None:
        return None, f"no {cur}->USD rate"
    age = now - int(r.get("t") or 0)
    if age > FX_MAX_AGE_S:
        return None, f"{cur}->USD rate is {age // 86400} days old"
    note = f"{cur} converted at a rate from {age // 86400} days ago" if age > 3 * 86400 else None
    return r["rate"] * sub, note


# --------------------------------------------------------------------------- step 2: history
def latest_close_date(spy_dates, now_utc):
    """Last finished session according to SPY's own bars (handles holidays and late bars)."""
    if not spy_dates:
        return None
    et = mc.now_eastern(now_utc)
    last = spy_dates[-1]
    s = mc.session(et.date())
    if last == et.date().isoformat() and s and et.time() < dt.time(s[1].hour, s[1].minute + 15):
        # today's bar is still forming (allow 15 min after the bell for the final print)
        return spy_dates[-2] if len(spy_dates) > 1 else None
    if last > et.date().isoformat():
        return spy_dates[-2] if len(spy_dates) > 1 else None
    return last


def clean_bars(raw, calendar, last_close, is_index=False):
    """Keep real sessions: on SPY's calendar, not after the latest close, no zero-volume
    placeholder days, and not the thin first days of a new listing."""
    cal = set(calendar) if calendar else None
    d_out, c_out = [], []
    for d, a, v in zip(raw["dates"], raw["adjclose"], raw["volume"]):
        if a is None or a <= 0:
            continue
        if last_close and d > last_close:
            continue
        if cal is not None and d not in cal:
            continue
        if not is_index and v is not None and v == 0:
            continue
        d_out.append(d)
        c_out.append(a)
    first_trade = _num((raw.get("meta") or {}).get("firstTradeDate"))
    if first_trade is not None and d_out:
        listed = dt.datetime.fromtimestamp(first_trade, dt.timezone.utc).date().isoformat()
        start = calendar[0] if calendar else d_out[0]
        near_listing = (dt.date.fromisoformat(d_out[0]) - dt.date.fromisoformat(listed)).days <= 10
        if listed >= start and near_listing:  # a new listing: its first days are thin
            d_out, c_out = d_out[THIN_FIRST_DAYS:], c_out[THIN_FIRST_DAYS:]
    return d_out, c_out


def trim_window(d, c, last_close):
    if not last_close:
        return d, c
    start = (dt.date.fromisoformat(last_close) - dt.timedelta(days=HIST_DAYS)).isoformat()
    i = 0
    while i < len(d) and d[i] < start:
        i += 1
    return d[i:], c[i:]


def merge_history(cached, new_d, new_c):
    """Splice new bars onto the cache. Adjusted closes get rescaled whenever a dividend
    or split happens, so the cache is multiplied by new/old at the earliest overlap."""
    old_d, old_c = cached.get("d") or [], cached.get("c") or []
    if not old_d:
        return new_d, new_c, "new"
    pos = {d: i for i, d in enumerate(old_d)}
    factor = None
    for d, c in zip(new_d, new_c):
        j = pos.get(d)
        if j is not None and old_c[j] and c:
            factor = c / old_c[j]
            break
    if factor is None:
        return None, None, "no overlap"
    first_new = new_d[0]
    keep = [(d, c * factor) for d, c in zip(old_d, old_c) if d < first_new]
    d = [k[0] for k in keep] + list(new_d)
    c = [k[1] for k in keep] + list(new_c)
    return d, c, ("rescaled" if abs(factor - 1) > 1e-6 else "extended")


def update_history(y, t, data_dir, calendar, last_close, now, is_index=False):
    """Returns a short status string. Never shrinks a cached history much (delistings)."""
    path = data_dir / "history" / hist_name(t)
    cached = read_json(path, {})
    old_d = cached.get("d") or []
    ref = dt.date.fromisoformat(last_close) if last_close else dt.datetime.fromtimestamp(now, dt.timezone.utc).date()
    full = not old_d or old_d[-1] < (ref - dt.timedelta(days=25)).isoformat()
    if full:
        raw = y.chart(t, rng="2y")
    else:
        p1 = dt.datetime.fromisoformat(old_d[-1]).replace(tzinfo=dt.timezone.utc) - dt.timedelta(days=20)
        raw = y.chart(t, period1=p1.timestamp(), period2=now + 86400)
    if not raw or not raw["dates"]:
        return "no data (kept cache)" if old_d else "no data"
    d, c = clean_bars(raw, calendar, last_close, is_index)
    if not d:
        return "no usable bars (kept cache)" if old_d else "no usable bars"
    splits = {s[0]: [s[0], s[1], s[2]] for s in (cached.get("s") or [])}
    for s in raw["splits"]:
        splits[s[0]] = [s[0], s[1], s[2]]
    if full:
        if old_d and len(d) < SHRINK_GUARD * len(old_d):
            return f"refetch shrank {len(old_d)}->{len(d)} bars (kept cache)"
        how = "full"
    else:
        d2, c2, how = merge_history(cached, d, c)
        if d2 is None:
            raw = y.chart(t, rng="2y")
            if not raw:
                return "refetch failed (kept cache)"
            d, c = clean_bars(raw, calendar, last_close, is_index)
            if old_d and len(d) < SHRINK_GUARD * len(old_d):
                return "refetch shrank (kept cache)"
            how = "full"
        else:
            d, c = d2, c2
    d, c = trim_window(d, c, last_close)
    meta = raw.get("meta") or {}
    write_json(path, {"t": t, "d": d, "c": [round(x, 4) for x in c],
                      "s": sorted(splits.values()), "cur": meta.get("currency") or cached.get("cur") or "USD",
                      "updated": now, "last": d[-1] if d else None})
    return how


# --------------------------------------------------------------------------- step 3: fundamentals
def fetch_fundamentals(y, t):
    ts = y.timeseries(t, FUND_TYPES)
    return ts


def latest(series):
    return series[-1] if series else None


def pick(ts, *names):
    for n in names:
        s = (ts or {}).get(n) or []
        if s:
            return s
    return []


def newest(ts, *names):
    """The most recently dated entry among several versions of one figure (earlier names
    win ties). Yahoo sometimes stops updating the trailing version but not the yearly one."""
    best = None
    for n in names:
        e = latest((ts or {}).get(n) or [])
        if e and (best is None or e[0] > best[0]):
            best = e
    return best


def clean_ratio(num, den):
    """A real split is a small whole-number ratio (2:1, 3:2, 8:1, 1:10...). Yahoo lists
    spin-offs as odd 'splits' like 1.0434:1 - those are ignored."""
    try:
        f = Fraction(num).limit_denominator(1000) / Fraction(den).limit_denominator(1000)
    except (ZeroDivisionError, ValueError, TypeError):
        return None
    if abs(float(f) - num / den) > 1e-6:
        return None
    if f.numerator > 50 or f.denominator > 50 or f == 1:
        return None
    if max(f.numerator, f.denominator) > 10 and min(f.numerator, f.denominator) != 1:
        return None
    return float(f)


def split_adjust(shares, as_of, splits):
    factor, applied = 1.0, []
    for d, n, de in splits or []:
        if d > as_of:
            r = clean_ratio(n, de)
            if r:
                factor *= r
                applied.append(f"{d} {n:g}:{de:g}")
    return shares * factor, applied


def cagr(series, years=3):
    """Growth per year over up to `years` years from annual values (oldest first)."""
    vals = [(d, v) for d, v, _c in series]
    if len(vals) < 2:
        return None, 0
    n = min(years, len(vals) - 1)
    a, b = vals[-1 - n][1], vals[-1][1]
    if a is None or b is None or a <= 0 or b <= 0:
        return None, n
    return (b / a) ** (1.0 / n) - 1.0, n


def derive_company(t, raw, price, hist_meta, state, now):
    """Turn raw Yahoo numbers into the values the page shows, with plain notes."""
    ts = raw.get("ts") or {}
    q = raw.get("quote") or {}
    notes = []
    out = {"fetched": raw.get("fetched")}

    def usd(entry, label):
        if not entry:
            return None, None
        d, v, cur = entry
        rate, note = fx_rate(state, cur, now)
        if rate is None:
            notes.append(f"{label}: {note}, left out")
            return None, d
        if note:
            notes.append(note)
        return v * rate, d

    fin_cur = None
    for s in ts.values():
        if s:
            fin_cur = s[-1][2]
            break
    out["currency"] = fin_cur or "USD"
    if fin_cur and fin_cur != "USD":
        notes.append(f"Reports in {fin_cur}; converted to US dollars at today's rate")

    out["fcf_ttm"], out["fcf_asof"] = usd(newest(ts, "trailingFreeCashFlow", "annualFreeCashFlow"), "Free cash flow")
    rev_a = pick(ts, "annualTotalRevenue", "annualOperatingRevenue")
    out["rev_ttm"], out["rev_asof"] = usd(
        newest(ts, "trailingTotalRevenue", "annualTotalRevenue")
        or newest(ts, "trailingOperatingRevenue", "annualOperatingRevenue"), "Revenue")
    out["debt"], out["debt_asof"] = usd(newest(ts, "quarterlyTotalDebt", "annualTotalDebt"), "Debt")
    out["cash"], out["cash_asof"] = usd(
        newest(ts, "quarterlyCashCashEquivalentsAndShortTermInvestments",
               "annualCashCashEquivalentsAndShortTermInvestments")
        or newest(ts, "quarterlyCashAndCashEquivalents"), "Cash")
    out["interest"], out["interest_asof"] = usd(newest(ts, "trailingInterestExpense", "annualInterestExpense"), "Interest expense")
    out["net_debt"] = (out["debt"] - out["cash"]) if (out["debt"] is not None and out["cash"] is not None) else None

    # history for growth (converted at today's rate, so growth is in local-currency terms)
    out["rev_hist"] = [[d, v] for d, v, _ in rev_a][-4:]
    out["fcf_hist"] = [[d, v] for d, v, _ in pick(ts, "annualFreeCashFlow")][-4:]
    out["rev_cagr"], out["rev_years"] = cagr(rev_a)
    out["fcf_cagr"], out["fcf_years"] = cagr(pick(ts, "annualFreeCashFlow"))

    # ---- shares and market value
    p_cur = (hist_meta or {}).get("cur") or q.get("currency") or "USD"
    p_rate, _ = fx_rate(state, p_cur, now)
    price_usd = price * p_rate if (price is not None and p_rate is not None) else None
    sh_entry = latest(pick(ts, "quarterlyOrdinarySharesNumber", "annualOrdinarySharesNumber"))
    reported, applied = None, []
    if sh_entry:
        reported, applied = split_adjust(sh_entry[1], sh_entry[0], (hist_meta or {}).get("s"))
        out["shares_reported_asof"] = sh_entry[0]
        if applied:
            notes.append("Share count adjusted for split(s): " + ", ".join(applied))
    out["shares_reported"] = reported

    mc_cache = state.setdefault("mcap", {})
    m_new = _num(q.get("marketCap"))
    q_price = _num(q.get("regularMarketPrice"))
    if m_new is not None and m_new > 0 and q_price:
        mc_cache[t] = {"mcap": m_new, "p": q_price, "t": int(q.get("_t") or now)}
    m = mc_cache.get(t)
    if m and now - int(m.get("t") or 0) > MCAP_MAX_AGE_S:
        m = None
    implied = (m["mcap"] / m["p"]) if (m and m.get("p")) else None
    if implied:  # the saved market value can be a week old: a split since then changes the count
        saved_on = mc.now_eastern(dt.datetime.fromtimestamp(int(m["t"]), dt.timezone.utc)).date().isoformat()
        implied, _applied = split_adjust(implied, saved_on, (hist_meta or {}).get("s"))

    if implied:
        out["mcap_asof"] = m["t"]
        if reported is None or reported <= 0 or abs(reported / implied - 1) > SHARE_MISMATCH:
            if reported:
                notes.append(f"Reported share count ({reported / 1e6:,.0f}M) doesn't fit Yahoo's market value; "
                             f"rebuilt as market value / price ({implied / 1e6:,.0f}M)")
            out["shares"], out["shares_src"] = implied, "market value / price"
        else:
            out["shares"], out["shares_src"] = reported, "reported"
        out["shares_fixable"] = True
    else:
        out["shares_fixable"] = False
        out["mcap_asof"] = None
        if reported and price_usd and 1e8 <= reported * price_usd <= 2e13 and reported >= 1e5:
            out["shares"], out["shares_src"] = reported, "reported share count (no market value from Yahoo)"
            notes.append("Yahoo sent no market value, so market value comes from the reported share count")
        else:
            out["shares"], out["shares_src"] = None, None
            if reported:
                notes.append("Reported share count looks impossible next to the price; left out")
    out["mcap"] = out["shares"] * price_usd if (out.get("shares") and price_usd) else None
    out["price_usd"] = price_usd
    out["notes"] = notes
    return out


def combine_classes(companies, sectors, raw_fund):
    """Share classes of one company (GOOG/GOOGL, FOX/FOXA) get one combined market value,
    but only when Yahoo's financials for them match (Yahoo sometimes gives a spin-off its
    parent's numbers)."""
    by_name = {}
    for t, c in companies.items():
        nm = (sectors.get(t) or {}).get("name")
        if nm:
            by_name.setdefault(nm.lower().strip(), []).append(t)
    groups = 0
    for nm, ts in by_name.items():
        if len(ts) < 2:
            continue

        def same(a, b):
            for k in ("rev_ttm", "fcf_ttm"):
                x, y_ = companies[a].get(k), companies[b].get(k)
                if x is None or y_ is None:
                    return False
                if abs(x - y_) > 0.01 * max(abs(x), abs(y_), 1):
                    return False
            return True

        members = [t for t in ts if same(ts[0], t)]
        if len(members) < 2:
            continue
        vals = [companies[t]["mcap"] for t in members
                if companies[t].get("mcap") and companies[t].get("shares_src") == "market value / price"]
        if not vals:
            vals = [companies[t]["mcap"] for t in members if companies[t].get("mcap")]
        if not vals:
            continue
        combined = statistics.fmean(vals)
        groups += 1
        for t in members:
            c = companies[t]
            c["group"] = sorted(members)
            c["mcap"] = combined
            if c.get("price_usd"):
                c["shares"] = combined / c["price_usd"]  # this class's price, whole company
                c["shares_src"] = "whole company (all share classes) / this class's price"
            c["notes"].append("One company with several share classes (" + ", ".join(sorted(members))
                              + "); market value is for the whole company")
    return groups


# --------------------------------------------------------------------------- stats
def returns_stats(hist, spy):
    d, c = hist.get("d") or [], hist.get("c") or []
    if len(c) < 30:
        return None
    r = [math.log(c[i] / c[i - 1]) for i in range(1, len(c)) if c[i] and c[i - 1]]
    out = {"n": len(c)}
    if len(r) >= 20:
        out["vol2y"] = statistics.pstdev(r) * math.sqrt(252)
        r1 = r[-252:]
        out["vol1y"] = statistics.pstdev(r1) * math.sqrt(252)
    if len(c) > 252:
        out["ret1y"] = c[-1] / c[-253] - 1
    out["ret_all"] = c[-1] / c[0] - 1
    peak, mdd = c[0], 0.0
    for x in c:
        peak = max(peak, x)
        mdd = min(mdd, x / peak - 1)
    out["maxdd"] = mdd
    if spy and spy.get("d"):
        sp = dict(zip(spy["d"], spy["c"]))
        pairs = [(sp.get(d[i - 1]), sp.get(d[i]), c[i - 1], c[i]) for i in range(1, len(d))]
        xs, ys = [], []
        for a0, a1, b0, b1 in pairs:
            if a0 and a1 and b0 and b1:
                xs.append(math.log(a1 / a0))
                ys.append(math.log(b1 / b0))
        if len(xs) > 60:
            mx, my = statistics.fmean(xs), statistics.fmean(ys)
            vx = sum((x - mx) ** 2 for x in xs)
            if vx > 0:
                out["beta"] = sum((x - mx) * (y_ - my) for x, y_ in zip(xs, ys)) / vx
    out["last"] = d[-1]
    return out


def median(vals):
    v = [x for x in vals if x is not None and math.isfinite(x)]
    return statistics.median(v) if v else None


# --------------------------------------------------------------------------- main
def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="run even when the market is closed")
    ap.add_argument("--tickers", help="comma list instead of tickers.txt (testing)")
    ap.add_argument("--data-dir", default=str(ROOT / "data"))
    ap.add_argument("--seed-from", default=os.environ.get("SITE_URL", ""))
    ap.add_argument("--budget", type=int, default=BUDGET_S, help="seconds for steps 2-3")
    ap.add_argument("--seed-only", action="store_true",
                    help="only restore data from the published site (used when code is pushed)")
    args = ap.parse_args(argv)

    t0 = time.time()
    now = int(t0)
    now_utc = dt.datetime.now(dt.timezone.utc)
    et = mc.now_eastern(now_utc)
    data_dir = Path(args.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    sectors = read_json(ROOT / "sectors.json", {})
    tickers = [t.strip().upper() for t in args.tickers.split(",")] if args.tickers else read_tickers(ROOT / "tickers.txt")
    if "SPY" not in tickers:
        tickers.insert(0, "SPY")
    status = {"started": now_utc.isoformat(timespec="seconds"), "eastern": et.isoformat(timespec="minutes"),
              "tickers": len(tickers)}

    def gh_output(changed, reason):
        status["result"] = reason
        log(f"Result: {reason} (publish={changed})")
        out = os.environ.get("GITHUB_OUTPUT")
        if out:
            with open(out, "a", encoding="utf-8") as f:
                f.write(f"changed={'true' if changed else 'false'}\n")

    if args.seed_only:
        seed_from(args.seed_from, data_dir, tickers)
        if not read_json(data_dir / "prices.json", {}).get("prices"):
            # publishing now would replace the live data with nothing
            return gh_output(False, "no saved data could be restored; not republishing")
        return gh_output(True, "code pushed; republishing the data we have")

    # Quiet days: weekends, NYSE holidays and outside the session -> keep the last data.
    s = mc.session(et.date())
    if not args.force:
        if not s:
            return gh_output(False, f"market closed today ({et:%a %b %d}); kept last data")
        o, c = s
        if et.time() < dt.time(o.hour, o.minute - 5 if o.minute >= 5 else 0) or \
                et.time() > dt.time(c.hour + 1, 15):  # GitHub often starts late; still catch the close
            return gh_output(False, f"outside market hours ({et:%H:%M} ET); kept last data")

    seed_from(args.seed_from, data_dir, tickers)
    prices_old = read_json(data_dir / "prices.json", {})
    # Several triggers (schedule + the self-chaining run) can land close together: skip
    # if the published prices are already under 12 minutes old.
    age = now - int(prices_old.get("generated_t") or 0)
    if not args.force and age < 12 * 60:
        return gh_output(False, f"prices published {age // 60} min ago; nothing to do")
    state = read_json(data_dir / "state.json", {})
    raw_fund = read_json(data_dir / "raw_fund.json", {})
    y = Yahoo()
    refusals = Refusals(MAX_REFUSED)
    fx_needed = {c for c in (state.get("currencies") or []) if c != "USD"}

    try:
        # ---- 1. prices
        prices, tnx, fresh = fetch_prices(y, tickers, fx_needed, state, refusals, prices_old)
        status["prices_fresh"] = fresh
        newest_day = max((_et_day(p.get("t")) for p in prices.values()), default="")
        status["prices_same_day"] = sum(1 for t in tickers if _et_day((prices.get(t) or {}).get("t")) == newest_day)
        log(f"Prices: {fresh}/{len(tickers)} fresh; 10-yr Treasury {tnx and tnx.get('y')}%")
        spy_t = (prices.get("SPY") or {}).get("t")
        spy_refreshed = spy_t != ((prices_old.get("prices") or {}).get("SPY") or {}).get("t")
        if not args.force and s and spy_t and spy_refreshed:
            spy_day = mc.now_eastern(dt.datetime.fromtimestamp(spy_t, dt.timezone.utc)).date()
            if spy_day < et.date() and et.time() > dt.time(10, 0):
                return gh_output(False, "SPY hasn't traded today (unlisted holiday?); kept last data")

        # ---- 2. history: SPY first, it sets the calendar and the latest close
        try:
            st = update_history(y, "SPY", data_dir, None, None, now)
        except Refused as e:
            refusals.add(f"SPY history: {e}")
            st = "refused (kept cache)"
        spy = read_json(data_dir / "history" / hist_name("SPY"), {})
        last_close = latest_close_date(spy.get("d") or [], now_utc)
        if last_close and spy.get("d"):
            # SPY's own file must not hold today's unfinished bar, and stays two years long
            k = len([d for d in spy["d"] if d <= last_close])
            d_, c_ = trim_window(spy["d"][:k], spy["c"][:k], last_close)
            if d_ != spy["d"]:
                spy.update({"d": d_, "c": c_, "last": d_[-1] if d_ else None})
                write_json(data_dir / "history" / hist_name("SPY"), spy)
        calendar = spy.get("d") or []
        status["latest_close"] = last_close
        # Tickers whose own price missed 2+ market closes (usually bought out or delisted):
        # list them so they can be dropped from tickers.txt / sectors.json.
        stopped = {}
        for t in tickers:
            pday = _et_day((prices.get(t) or {}).get("t"))
            if sum(1 for d in calendar if d > pday) >= 2:
                stopped[t] = f"last price {pday}" if pday else "no price from Yahoo"
        if stopped:
            status["stopped_trading"] = stopped
            log(f"Stopped trading (no price for 2+ closes): {', '.join(sorted(stopped))}")
        log(f"SPY history {st}; latest market close {last_close}")
        if not last_close:
            raise Stop("no SPY history")

        hist_last = {}
        for t in tickers:
            h = read_json(data_dir / "history" / hist_name(t), None) if t != "SPY" else spy
            hist_last[t] = (h or {}).get("last") or ""
        todo = sorted((t for t in tickers if t != "SPY" and hist_last[t] != last_close), key=lambda t: hist_last[t])  # != also catches a bad future bar
        fund_due = sorted((t for t in tickers if (sectors.get(t) or {}).get("sector") != "Benchmark"
                           and now - int((raw_fund.get(t) or {}).get("fetched") or 0) > FUND_EVERY_S),
                          key=lambda t: int((raw_fund.get(t) or {}).get("fetched") or 0))
        log(f"History to extend: {len(todo)}; financials due: {len(fund_due)}")

        deadline = t0 + args.budget
        hist_done, hist_msgs = 0, {}

        def run_batches(items, fn, label):
            done = 0
            with cf.ThreadPoolExecutor(WORKERS) as ex:
                for i in range(0, len(items), BATCH):
                    if time.time() > deadline or refusals.stopped:
                        break
                    batch = items[i:i + BATCH]
                    futs = {ex.submit(fn, t): t for t in batch}
                    refused = 0
                    for f in cf.as_completed(futs):
                        try:
                            f.result()
                            done += 1
                        except Refused as e:
                            refused += 1
                            hist_msgs[futs[f]] = f"refused: {e}"
                        except Exception as e:  # one bad ticker never kills the run
                            hist_msgs[futs[f]] = f"error: {e}"
                            log(f"  {futs[f]}: {e!r}")
                    if refused * 2 >= len(batch):
                        refusals.add(f"{label} {batch[0]}..")
            return done

        def do_hist(t):
            hist_msgs[t] = update_history(y, t, data_dir, calendar, last_close, now,
                                          is_index=t.startswith("^"))

        hist_done = run_batches(todo, do_hist, "history")
        status["history_updated"] = hist_done
        status["history_left"] = len(todo) - hist_done
        kept = {t: m for t, m in hist_msgs.items() if "kept" in m or "no " in m}
        if kept:
            status["history_kept_cache"] = kept
        log(f"History: {hist_done}/{len(todo)} updated in {time.time() - t0:.0f}s")

        # ---- 3. fundamentals (weekly per company) + market values
        mcap_arrived = 0
        if fund_due and time.time() < deadline:
            # market values first, 50 per request
            due_now = fund_due[:]
            quotes = {}
            for i in range(0, len(due_now), 50):
                if time.time() > deadline or refusals.stopped:
                    break
                try:
                    quotes.update(y.quote(due_now[i:i + 50]))
                except Refused as e:
                    refusals.add(f"market values {due_now[i]}..: {e}")

            arrived, no_answer = [], []

            def do_fund(t):
                ts = fetch_fundamentals(y, t)
                if ts is None:
                    no_answer.append(t)
                    return
                q = quotes.get(t) or {}
                if _num(q.get("marketCap")):
                    arrived.append(t)
                rec = {"fetched": now, "ts": ts,
                       "quote": {"marketCap": q.get("marketCap"), "regularMarketPrice": q.get("regularMarketPrice"),
                                 "currency": q.get("currency"), "financialCurrency": q.get("financialCurrency"),
                                 "_t": q.get("regularMarketTime") or now}}
                if not any(ts.values()) and raw_fund.get(t):
                    rec["ts"] = raw_fund[t].get("ts") or {}  # empty answer: keep last numbers
                raw_fund[t] = rec

            fdone = run_batches(due_now, do_fund, "financials") - len(no_answer)
            if no_answer:
                status["financials_no_answer"] = sorted(no_answer)
            mcap_arrived = len(arrived)
            status["financials_updated"] = fdone
            status["financials_left"] = len(fund_due) - fdone
            status["market_values_arrived"] = f"{mcap_arrived} of {fdone} companies refreshed"
            log(f"Financials: {fdone}/{len(fund_due)}; market values arrived for {mcap_arrived} of {fdone}")
        else:
            status["financials_left"] = len(fund_due)
    except Stop as e:
        status["refused"] = refusals.notes
        write_json(data_dir / "status_failed.json", clean(status), pretty=True)
        return gh_output(False, f"stopped: {e}; last published data kept")

    # ---- 4/5. derive + write
    currencies = set(state.get("currencies") or [])
    for t, r in raw_fund.items():
        for s_ in (r.get("ts") or {}).values():
            for _d, _v, c in s_:
                currencies.add(c)
    state["currencies"] = sorted(currencies)
    missing_fx = sorted(c for c in currencies if c != "USD" and c not in (state.get("fx") or {}))
    if missing_fx:  # first time we see a currency: get its rate now rather than next run
        try:
            got = y.spark([f"{c}=X" for c in missing_fx][:BATCH])
            for c in missing_fx:
                q = got.get(f"{c}=X")
                if q and q["p"] > 0:
                    state.setdefault("fx", {})[c] = {"rate": 1.0 / q["p"], "t": q["t"]}
        except Refused as e:
            log(f"FX rates for {missing_fx} refused ({e}); tried again next run")

    companies = {}
    for t in tickers:
        if t not in raw_fund:
            continue
        h = read_json(data_dir / "history" / hist_name(t), {})
        price = (prices.get(t) or {}).get("p")
        companies[t] = derive_company(t, raw_fund[t], price, h, state, now)
    groups = combine_classes(companies, sectors, raw_fund)

    stats = {}
    for t in tickers:
        h = spy if t == "SPY" else read_json(data_dir / "history" / hist_name(t), {})
        st_ = returns_stats(h, spy if t != "SPY" else None)
        if st_:
            stats[t] = st_

    # sector medians (each company counted once even with several share classes)
    sect = {}
    seen_groups = set()
    for t, c in companies.items():
        g = tuple(c.get("group") or [t])
        if g in seen_groups:
            continue
        seen_groups.add(g)
        sec = (sectors.get(t) or {}).get("sector") or "Other"
        e = sect.setdefault(sec, {"fcf_yield": [], "vol1y": [], "rev_cagr": []})
        if c.get("fcf_ttm") is not None and c.get("mcap"):
            e["fcf_yield"].append(c["fcf_ttm"] / c["mcap"])
        e["vol1y"].append((stats.get(t) or {}).get("vol1y"))
        e["rev_cagr"].append(c.get("rev_cagr"))
    sector_medians = {k: {"fcf_yield": median(v["fcf_yield"]), "vol1y": median(v["vol1y"]),
                          "rev_cagr": median(v["rev_cagr"]), "n": len(v["fcf_yield"])} for k, v in sect.items()}

    finished = dt.datetime.now(dt.timezone.utc)
    write_json(data_dir / "prices.json", clean({
        "generated": finished.isoformat(timespec="seconds"), "generated_t": int(finished.timestamp()),
        "latest_close": last_close, "tnx": tnx, "erp": ERP, "prices": prices}, 8))
    write_json(data_dir / "fundamentals.json", clean({
        "generated": finished.isoformat(timespec="seconds"), "erp": ERP,
        "sector_medians": sector_medians, "companies": companies}))
    write_json(data_dir / "stats.json", clean({"latest_close": last_close, "stats": stats}, 5))
    write_json(data_dir / "raw_fund.json", clean(raw_fund, 10))
    write_json(data_dir / "state.json", clean(state, 10))
    status.update({"finished": finished.isoformat(timespec="seconds"), "seconds": round(time.time() - t0),
                   "yahoo_calls": y.calls, "refused_batches": refusals.count, "share_class_groups": groups,
                   "companies_with_financials": len(companies)})
    if refusals.notes:
        status["refused"] = refusals.notes
    write_json(data_dir / "status.json", clean(status), pretty=True)
    gh_output(True, "updated")


if __name__ == "__main__":
    main()
