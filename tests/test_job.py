"""Offline tests for the data job. Run: python -m unittest discover tests"""
import datetime as dt
import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch_prices as fp  # noqa: E402
import marketclock as mc  # noqa: E402

DAY = 86400
NOW = int(dt.datetime(2026, 12, 22, 18, tzinfo=dt.timezone.utc).timestamp())


def company(ts, quote, price, splits=()):
    raw = {"ts": ts, "quote": quote, "fetched": NOW}
    return fp.derive_company("X", raw, price, {"s": list(splits), "cur": "USD"}, {}, NOW)


class Clock(unittest.TestCase):
    def test_nyse_2026_and_2027_holidays(self):
        want = {"2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
                "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"}
        self.assertEqual({d.isoformat() for d in mc.holidays(2026)}, want)
        self.assertIn(dt.date(2027, 6, 18), mc.holidays(2027))
        self.assertIn(dt.date(2027, 12, 24), mc.holidays(2027))

    def test_early_closes(self):
        self.assertEqual({d.isoformat() for d in mc.early_closes(2026)}, {"2026-11-27", "2026-12-24"})

    def test_daylight_saving(self):
        u = lambda *a: dt.datetime(*a, tzinfo=dt.timezone.utc)
        self.assertEqual([mc.eastern_offset(u(2026, 3, 8, 6, 59)), mc.eastern_offset(u(2026, 3, 8, 7)),
                          mc.eastern_offset(u(2026, 11, 1, 5, 59)), mc.eastern_offset(u(2026, 11, 1, 6))], [-5, -4, -4, -5])


class Fundamentals(unittest.TestCase):
    def test_newest_wins_and_first_name_wins_ties(self):
        ts = {"a": [("2025-06-30", 1, "USD")], "b": [("2025-12-31", 2, "USD")], "c": [("2025-12-31", 3, "USD")]}
        self.assertEqual(fp.newest(ts, "a", "b", "c")[1], 2)
        self.assertIsNone(fp.newest(ts, "zzz"))

    def test_stale_trailing_cash_flow_loses_to_newer_annual(self):
        c = company({"trailingFreeCashFlow": [("2025-06-30", 10, "USD")],
                     "annualFreeCashFlow": [("2025-09-30", 20, "USD")]}, {}, 5)
        self.assertEqual((c["fcf_ttm"], c["fcf_asof"]), (20, "2025-09-30"))

    def test_split_after_the_saved_market_value(self):
        # $1B at $100 = 10M shares; a 10:1 split follows, price now $10 -> still $1B
        q = {"marketCap": 1e9, "regularMarketPrice": 100, "_t": NOW - 3 * DAY}
        c = company({"quarterlyOrdinarySharesNumber": [("2026-09-30", 1e7, "USD")]}, q, 10, [("2026-12-21", 10, 1)])
        self.assertAlmostEqual(c["shares"], 1e8)
        self.assertAlmostEqual(c["mcap"], 1e9)

    def test_spinoff_ratio_is_not_a_split(self):
        self.assertIsNone(fp.clean_ratio(1061, 1000))
        self.assertEqual([fp.clean_ratio(3, 2), fp.clean_ratio(1, 10)], [1.5, 0.1])

    def test_cagr(self):
        s = [("a", 100, ""), ("b", 1, ""), ("c", 1, ""), ("d", 133.1, "")]
        self.assertAlmostEqual(fp.cagr(s)[0], 0.1)
        self.assertIsNone(fp.cagr([("a", -1, ""), ("b", 5, "")])[0])


class History(unittest.TestCase):
    def test_merge_rescales_after_a_dividend(self):
        d, c, how = fp.merge_history({"d": ["1", "2", "3"], "c": [10, 20, 30]}, ["2", "3", "4"], [10, 15, 16])
        self.assertEqual((d, c, how), (["1", "2", "3", "4"], [5, 10, 15, 16], "rescaled"))

    def test_todays_unfinished_bar_is_not_a_close(self):
        days = ["2026-12-21", "2026-12-22"]
        u = lambda h, m: dt.datetime(2026, 12, 22, h, m, tzinfo=dt.timezone.utc)
        self.assertEqual(fp.latest_close_date(days, u(18, 0)), "2026-12-21")
        self.assertEqual(fp.latest_close_date(days, u(21, 16)), "2026-12-22")

    def test_stats(self):
        s = fp.returns_stats({"d": [str(i) for i in range(40)], "c": [100, 50] * 20}, None)
        self.assertAlmostEqual(s["maxdd"], -0.5)


class Publishing(unittest.TestCase):
    def run_seed_only(self, folder):
        out = Path(folder) / "gh.txt"
        os.environ["GITHUB_OUTPUT"] = str(out)
        try:
            with redirect_stdout(io.StringIO()):
                fp.main(["--seed-only", "--seed-from", "", "--data-dir", str(Path(folder) / "data")])
        finally:
            del os.environ["GITHUB_OUTPUT"]
        return out.read_text()

    def test_push_never_publishes_an_empty_site(self):
        with tempfile.TemporaryDirectory() as t:
            self.assertIn("changed=false", self.run_seed_only(t))
            fp.write_json(Path(t) / "data" / "prices.json", {"prices": {"SPY": {"p": 1, "t": NOW}}})
            self.assertTrue(self.run_seed_only(t).endswith("changed=true\n"))


if __name__ == "__main__":
    unittest.main()
