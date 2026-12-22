"""Builds tickers.txt and sectors.json (run by hand when the index changes).

    python scripts/build_tickers.py

Sources: iShares IWB (Russell 1000) holdings file, Wikipedia's S&P 500 list,
a few extra defense/industrial names, SPY and the sector ETFs. Names come from
Yahoo when it answers, so the ticker box suggests real company names.
Standard library only.
"""
import csv
import html
import io
import json
import re
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from yahoo import Yahoo, Refused  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
IWB_URL = "https://www.ishares.com/us/products/239707/ishares-russell-1000-etf/latest-holdings.csv"
SP_URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"

# Sector ETFs (the "Select Sector SPDR" funds) - the page compares each sector of a
# portfolio with its ETF.
BENCHMARKS = {
    "SPY": "SPDR S&P 500 ETF (whole market)",
    "XLK": "Technology Select Sector SPDR", "XLF": "Financial Select Sector SPDR",
    "XLV": "Health Care Select Sector SPDR", "XLY": "Consumer Discretionary Select Sector SPDR",
    "XLP": "Consumer Staples Select Sector SPDR", "XLE": "Energy Select Sector SPDR",
    "XLI": "Industrial Select Sector SPDR", "XLB": "Materials Select Sector SPDR",
    "XLU": "Utilities Select Sector SPDR", "XLRE": "Real Estate Select Sector SPDR",
    "XLC": "Communication Services Select Sector SPDR",
}
# Extra defense / industrial names (some are not in either index, e.g. Canadian rails).
EXTRAS = {
    "LMT": "Industrials", "NOC": "Industrials", "GD": "Industrials", "LHX": "Industrials",
    "HII": "Industrials", "RTX": "Industrials", "BA": "Industrials", "TXT": "Industrials",
    "LDOS": "Industrials", "BAH": "Industrials", "CACI": "Industrials", "SAIC": "Industrials",
    "KTOS": "Industrials", "AVAV": "Industrials", "BWXT": "Industrials", "MRCY": "Industrials",
    "DY": "Industrials", "MTZ": "Industrials", "PWR": "Industrials", "GEV": "Industrials",
    "ETN": "Industrials", "VRT": "Industrials", "CAT": "Industrials", "GE": "Industrials",
    "UNP": "Industrials", "NSC": "Industrials", "CSX": "Industrials", "CP": "Industrials",
    "CNI": "Industrials", "TDG": "Industrials", "HEI": "Industrials",
}
SECTOR_FIX = {"Communication": "Communication Services", "Information Tech": "Information Technology"}


def fetch_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (DCF Lab ticker builder)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8-sig", "replace")


def yahoo_symbol(t):
    return t.strip().upper().replace(" ", "-").replace(".", "-").replace("/", "-")


def iwb():
    text = fetch_text(IWB_URL)
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if l.startswith("Ticker,")), None)
    if start is None:
        raise SystemExit("iShares file did not look like a holdings CSV")
    out = {}
    for r in csv.DictReader(io.StringIO("\n".join(lines[start:]))):
        if (r.get("Asset Class") or "").strip() != "Equity":
            continue
        if "NO MARKET" in (r.get("Exchange") or "").upper():
            continue
        t = (r.get("Ticker") or "").strip()
        if not t or t == "-":
            continue
        sec = (r.get("Sector") or "").strip()
        out[yahoo_symbol(t)] = {"sector": SECTOR_FIX.get(sec, sec), "name": (r.get("Name") or "").strip().title()}
    return out


def sp500():
    page = fetch_text(SP_URL)
    i = page.find('id="constituents"')
    table = page[i:page.find("</table>", i)]
    out = {}
    for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table, re.S):
        cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip()
                 for c in re.findall(r"<td\b[^>]*>(.*?)</td>", row, re.S)]
        if len(cells) >= 3 and cells[0]:
            out[yahoo_symbol(cells[0])] = {"sector": cells[2], "name": cells[1]}
    return out


def main():
    print("Downloading iShares IWB holdings...")
    r1000 = iwb()
    print(f"  {len(r1000)} Russell 1000 stocks")
    print("Reading Wikipedia S&P 500 list...")
    sp = sp500()
    print(f"  {len(sp)} S&P 500 members")
    if len(r1000) < 900 or len(sp) < 490:
        raise SystemExit("A source list looks too short - stopping so tickers.txt isn't damaged.")

    info = {}
    for t, v in r1000.items():
        info[t] = dict(v)
    for t, v in sp.items():  # Wikipedia's names and sectors are cleaner
        info[t] = {"sector": v["sector"] or info.get(t, {}).get("sector", ""), "name": v["name"]}
    for t, sec in EXTRAS.items():
        info.setdefault(t, {"sector": sec, "name": t})
    for t, name in BENCHMARKS.items():
        info[t] = {"sector": "Benchmark", "name": name}

    # Real names from Yahoo; drop symbols Yahoo doesn't know.
    y = Yahoo()
    syms = sorted(info)
    unknown = []
    try:
        for i in range(0, len(syms), 50):
            batch = syms[i:i + 50]
            q = y.quote(batch)
            for s in batch:
                row = q.get(s)
                if not row:
                    unknown.append(s)
                    continue
                if info[s]["sector"] != "Benchmark":
                    nm = row.get("longName") or row.get("shortName")
                    if nm:
                        info[s]["name"] = html.unescape(nm)
    except Refused as e:
        print(f"  Yahoo refused ({e}); keeping index names and all symbols.")
        unknown = []
    if len(unknown) > 0.05 * len(syms):
        raise SystemExit(f"Yahoo didn't recognise {len(unknown)} of {len(syms)} symbols, which looks like a bad "
                         "answer rather than delistings - stopping so tickers.txt isn't damaged.")
    for s in unknown:
        print(f"  Yahoo doesn't know {s} - left out")
        info.pop(s, None)

    bench = [t for t in BENCHMARKS if t in info]
    stocks = sorted(t for t in info if t not in BENCHMARKS)
    with open(ROOT / "tickers.txt", "w", encoding="utf-8", newline="\n") as f:
        f.write("# DCF Lab tickers (Yahoo symbols; class shares use a dash, e.g. BRK-B).\n")
        f.write("# Russell 1000 (iShares IWB) + S&P 500 + extra defense/industrial names.\n")
        f.write("# Benchmarks: SPY and the sector ETFs. One symbol per line; # starts a comment.\n")
        f.write("# Benchmarks\n" + "\n".join(bench) + "\n# Stocks\n" + "\n".join(stocks) + "\n")
    with open(ROOT / "sectors.json", "w", encoding="utf-8", newline="\n") as f:
        rows = [json.dumps(t) + ": " + json.dumps(info[t], ensure_ascii=False) for t in bench + stocks]
        f.write("{\n" + ",\n".join(rows) + "\n}\n")  # one ticker per line, easy to edit
    print(f"Wrote tickers.txt ({len(bench)} benchmarks + {len(stocks)} stocks) and sectors.json")


if __name__ == "__main__":
    main()
