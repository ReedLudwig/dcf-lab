"""Small Yahoo Finance client, standard library only.

Used by fetch_prices.py (the data job) and build_tickers.py (one-time list builder).
Every call returns plain Python data or None. A refusal (HTTP 401/403/429 or the
network being unreachable) raises Refused so the caller can count refused batches.
"""
import datetime as dt
import gzip
import http.cookiejar
import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
Q1 = "https://query1.finance.yahoo.com"
Q2 = "https://query2.finance.yahoo.com"


class Refused(Exception):
    """Yahoo said no (401/403/429) or could not be reached."""


def _num(x):
    """Float or None. Rejects NaN/inf and non-numbers (0 is a real value)."""
    if isinstance(x, bool) or x is None:
        return None
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return f


class Yahoo:
    def __init__(self, timeout=20):
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))
        self.timeout = timeout
        self.crumb = None
        self._lock = threading.Lock()
        self.calls = 0

    # ---- raw HTTP ---------------------------------------------------------
    def _open(self, url):
        req = urllib.request.Request(url, headers={
            "User-Agent": UA, "Accept": "application/json,text/plain,*/*",
            "Accept-Encoding": "gzip"})
        with self.opener.open(req, timeout=self.timeout) as r:
            data = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                data = gzip.decompress(data)
            return data.decode("utf-8", "replace")

    def get_json(self, url, params=None, retries=2):
        if params:
            url += "?" + urllib.parse.urlencode(params, safe=",^=")
        for attempt in range(retries + 1):
            self.calls += 1
            try:
                return json.loads(self._open(url))
            except urllib.error.HTTPError as e:
                if e.code == 429 and attempt < retries:
                    time.sleep(3 * (attempt + 1))
                    continue
                if e.code in (401, 403, 429):
                    raise Refused(f"HTTP {e.code}")
                if e.code >= 500 and attempt < retries:
                    time.sleep(1 + attempt)
                    continue
                # 404 / 400: Yahoo usually sends a JSON error body; treat as "no data"
                return None
            except json.JSONDecodeError:
                return None
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                if attempt < retries:
                    time.sleep(1 + attempt)
                    continue
                raise Refused(f"network: {e}")
        return None

    # ---- crumb (needed only by the quote endpoint) -----------------------
    def _get_crumb(self, force=False):
        with self._lock:
            if self.crumb and not force:
                return self.crumb
            try:
                self._open("https://fc.yahoo.com")
            except Exception:
                pass  # fc.yahoo.com answers 404 but still sets the cookie
            try:
                c = self._open(Q2 + "/v1/test/getcrumb").strip()
            except urllib.error.HTTPError as e:
                raise Refused(f"crumb HTTP {e.code}")
            except Exception as e:
                raise Refused(f"crumb: {e}")
            if not c or "<" in c or len(c) > 40:
                raise Refused("crumb: unexpected answer")
            self.crumb = c
            return c

    # ---- endpoints ----------------------------------------------------------
    def spark(self, symbols):
        """Current price for up to 20 symbols -> {sym: {"p": price, "t": epoch}}."""
        d = self.get_json(Q1 + "/v8/finance/spark",
                          {"symbols": ",".join(symbols), "range": "1d", "interval": "1d"})
        out = {}
        if not isinstance(d, dict):
            return out
        for sym, v in d.items():
            if not isinstance(v, dict):
                continue
            closes = [c for c in (v.get("close") or []) if _num(c) is not None]
            ts = [t for t in (v.get("timestamp") or []) if t]
            if closes and ts:
                p = _num(closes[-1])
                if p is not None and p > 0:
                    out[sym] = {"p": p, "t": int(ts[-1])}
        return out

    def chart(self, symbol, rng=None, period1=None, period2=None):
        """Daily bars. Returns dict with dates (exchange-local YYYY-MM-DD), close,
        adjclose, volume, splits [(date, numerator, denominator)], meta."""
        params = {"interval": "1d", "events": "split", "includeAdjustedClose": "true"}
        if rng:
            params["range"] = rng
        else:
            params["period1"] = int(period1)
            params["period2"] = int(period2)
        d = self.get_json(Q1 + "/v8/finance/chart/" + urllib.parse.quote(symbol), params)
        try:
            res = d["chart"]["result"][0]
        except (TypeError, KeyError, IndexError):
            return None
        meta = res.get("meta") or {}
        off = int(meta.get("gmtoffset") or 0)
        ts = res.get("timestamp") or []
        q = ((res.get("indicators") or {}).get("quote") or [{}])[0]
        adj = ((res.get("indicators") or {}).get("adjclose") or [{}])[0].get("adjclose") or []
        closes = q.get("close") or []
        vols = q.get("volume") or []
        dates, c, a, v = [], [], [], []
        for i, t in enumerate(ts):
            day = (dt.datetime.fromtimestamp(t, dt.timezone.utc) + dt.timedelta(seconds=off)).date().isoformat()
            ci = _num(closes[i]) if i < len(closes) else None
            ai = _num(adj[i]) if i < len(adj) else None
            vi = _num(vols[i]) if i < len(vols) else None
            if dates and dates[-1] == day:  # duplicate bar for the same day: keep the later one
                dates.pop(); c.pop(); a.pop(); v.pop()
            dates.append(day); c.append(ci); a.append(ai if ai is not None else ci); v.append(vi)
        splits = []
        for s in ((res.get("events") or {}).get("splits") or {}).values():
            n, de = _num(s.get("numerator")), _num(s.get("denominator"))
            if n and de and s.get("date"):
                sd = (dt.datetime.fromtimestamp(s["date"], dt.timezone.utc) + dt.timedelta(seconds=off)).date().isoformat()
                splits.append((sd, n, de))
        splits.sort()
        return {"dates": dates, "close": c, "adjclose": a, "volume": v,
                "splits": splits, "meta": meta}

    def quote(self, symbols, fields=("marketCap", "sharesOutstanding", "regularMarketPrice",
                                    "financialCurrency", "currency", "longName", "shortName",
                                    "quoteType", "regularMarketTime")):
        """Up to 50 symbols -> {sym: {...}}. Needs a crumb; refreshes it once on 401."""
        for attempt in range(2):
            crumb = self._get_crumb(force=attempt > 0)
            try:
                d = self.get_json(Q2 + "/v7/finance/quote",
                                  {"symbols": ",".join(symbols), "fields": ",".join(fields),
                                   "crumb": crumb}, retries=1)
            except Refused:
                if attempt == 0:
                    continue
                raise
            try:
                rows = d["quoteResponse"]["result"] or []
            except (TypeError, KeyError):
                return {}
            return {r.get("symbol"): r for r in rows if r.get("symbol")}
        return {}

    def timeseries(self, symbol, types, years=4):
        """Reported financials -> {type: [(asOfDate, value, currency), ...] oldest first}."""
        now = int(time.time())
        d = self.get_json(Q1 + "/ws/fundamentals-timeseries/v1/finance/timeseries/"
                          + urllib.parse.quote(symbol),
                          {"symbol": symbol, "type": ",".join(types),
                           "period1": now - years * 366 * 86400, "period2": now + 86400})
        out = {}
        try:
            results = d["timeseries"]["result"] or []
        except (TypeError, KeyError):
            return None
        for r in results:
            t = ((r.get("meta") or {}).get("type") or [None])[0]
            vals = []
            for e in r.get(t) or []:
                if not e:
                    continue
                v = _num((e.get("reportedValue") or {}).get("raw"))
                if v is None or not e.get("asOfDate"):
                    continue
                vals.append((e["asOfDate"], v, e.get("currencyCode") or "USD"))
            vals.sort()
            out[t] = vals
        return out
