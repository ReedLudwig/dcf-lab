/* Browser tests for the DCF engine, the spreadsheet reader and the Odds edits.
   Run: python scripts/preview.py, then open http://localhost:8790/tests/
   Nothing here touches the network except the two sample files. */
"use strict";
(async () => {
  await DL.ready;
  const E = DL.dcf, O = DL.odds, res = [];
  const test = async (name, fn) => { try { await fn(); res.push({ name, ok: true }); } catch (e) { res.push({ name, ok: false, why: e.message }); } };
  const near = (a, b, tol, what) => { if (!(Math.abs(a - b) <= (tol == null ? 1e-9 : tol))) throw new Error(`${what || "value"}: got ${a}, expected ${b}`); };
  const is = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what || "value"}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); };
  const yes = (c, what) => { if (!c) throw new Error(what); };
  const book = (sheets) => { const wb = XLSX.utils.book_new(); Object.entries(sheets).forEach(([n, rows]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), n)); return wb; };
  // write and re-read, so cells look the way a real file's do
  const read = (sheets, name) => DL.parse.buffer(XLSX.write(typeof sheets.SheetNames === "object" ? sheets : book(sheets), { type: "array", bookType: "xlsx" }), name || "x.xlsx").model;
  DL.data.sectors = { UNP: { sector: "Industrials", name: "Union Pacific" }, ALL: { sector: "Financials", name: "Allstate" }, BNK: { sector: "Financials", name: "Bank" } };
  const hand = () => ({ base: 1000, baseType: "revenue", growth: [0.1, 0.05], margin: [0.2, 0.2], fcf: [], wacc: 0.1, tg: 0.02, shares: 10, netDebt: 100 });

  /* ---- engine ---- */
  await test("value matches a DCF worked by hand", () => {
    const f1 = 1000 * 1.1 * 0.2, f2 = 1000 * 1.1 * 1.05 * 0.2;
    near(E.value(hand()), (f1 / 1.1 + f2 / 1.21 + (f2 * 1.02) / 0.08 / 1.21 - 100) / 10, 1e-9);
  });
  await test("no value when the discount rate is not above terminal growth", () => yes(Number.isNaN(E.value({ ...hand(), tg: 0.1 })), "should be NaN"));
  await test("implied growth reproduces the price", () => {
    const m = hand(), g = E.impliedGrowth(m, 250), d = g - E.mean(m.growth);
    near(E.value(m, { dg: d }), 250, 1e-6);
  });
  await test("same inputs and seed give the same odds; bear/bull are the 10th/90th percentiles", () => {
    const m = { ...hand(), cases: { bear: { growth: 0.02, margin: 0.15, wacc: 0.12, tg: 0.01 }, bull: { growth: 0.12, margin: 0.25, wacc: 0.09, tg: 0.03 } } };
    is(E.simulate(m, 200, 5000, "s").probAbove, E.simulate(m, 200, 5000, "s").probAbove);
    const r = E.ranges(m).growth, rnd = E.rng("q");
    let lo = 0, hi = 0; const n = 100000;
    for (let i = 0; i < n; i++) { const z = rnd.normal(), g = r.base + z * (z >= 0 ? r.sdUp : r.sdDown); if (g < 0.02) lo++; if (g > 0.12) hi++; }
    near(lo / n, 0.1, 0.005, "share below bear"); near(hi / n, 0.1, 0.005, "share above bull");
  });
  await test("a zero cash-flow year does not break explicit cash flows", () => yes(DL.isNum(E.value({ ...hand(), growth: [-1, 0.05], fcf: [50, 60] }, { dg: 0.01 })), "not a number"));
  await test("reverse DCF returns the growth that built the price", () => {
    let s = 0, f = 100; for (let t = 1; t <= 10; t++) { f *= 1.07; s += f / 1.09 ** t; } s += (f * 1.02) / 0.07 / 1.09 ** 10;
    near(E.reverse(100, s, 0.09, 0.02, 10).g, 0.07, 1e-9);
  });
  await test("reverse DCF pairs cash before interest with enterprise value, and equity for banks", () => {
    const co = { fcf_ttm: 100, interest: 50, mcap: 1000, net_debt: 400 };
    const a = E.reverseInputs(co, "Industrials"); near(a.cash, 139.5); is(a.target, 1400);
    const b = E.reverseInputs(co, "Financials"); is([b.cash, b.target, b.basis], [100, 1000, "equity"]);
    is(E.reverseInputs({ ...co, interest: null }, "Industrials").target, 1000);
  });

  /* ---- reader ---- */
  const Y = ["", "2025A", "2026E", "2027E", "2028E"];
  const base = [["Ticker", "UNP"], ["($ in millions)"], Y, ["Revenue", 1000, 1100, 1200, 1300], ["Free cash flow", 90, 110, 120, 130], ["WACC", 0.09], ["Terminal growth", 0.025], ["Diluted shares", 10], ["Net debt", 100]];
  const swap = (label, row) => base.map((r) => (r[0] === label ? row : r));
  await test("plain sheet: base, forecast, margin, unit", () => {
    const m = read({ DCF: base });
    is([m.ticker, m.base, m.revenue, m.fcf, m.wacc, m.tg, m.shares, m.netDebt], ["UNP", 1000, [1100, 1200, 1300], [110, 120, 130], 0.09, 0.025, 10, 100]);
    is(m.moneyUnit, 1e6); near(m.margin[0], 0.1);
  });
  await test("numbers 10, 11, 12 are not read as the years 2010-2012", () => is(read({ DCF: [["Capex", null, 10, 11, 12, 13, 14, 15]].concat(base) }).revenue, [1100, 1200, 1300]));
  await test("a rate below 1 in a whole-number percent row", () => is(read({ DCF: base.concat([["Revenue growth", null, 12, 8, 0.9]]) }).growth.map((x) => +x.toFixed(4)), [0.12, 0.08, 0.009]));
  await test("'Less: net debt' entered as a negative is debt", () => is(read({ DCF: swap("Net debt", ["Less: net debt", -100]) }).netDebt, 100));
  await test("plain negative net debt stays net cash", () => is(read({ DCF: swap("Net debt", ["Net debt", -100]) }).netDebt, -100));
  await test("negative debt line and cash still give debt minus cash", () => {
    const rows = base.filter((r) => r[0] !== "Net debt").concat([["Less: debt", -500], ["Plus: cash", 200]]);
    is(read({ DCF: rows }).netDebt, 300);
  });
  await test("cells like $1.1B and 610M carry their own unit", () => {
    const m = DL.oddsNormalize(read({ DCF: swap("Net debt", ["Net debt", "$1.1B"]).map((r) => (r[0] === "Diluted shares" ? ["Diluted shares", "610M"] : r)) }));
    is([m.netDebt, m.shares, m.base], [1.1e9, 610e6, 1e9]);
  });
  await test("date headers (12/31/2026) are years", () => {
    const wb = book({ DCF: swap("", ["", new Date(Date.UTC(2025, 11, 31)), 0, 0, 0]) }), ws = wb.Sheets.DCF;
    ["B3", "C3", "D3", "E3"].forEach((a, i) => (ws[a] = { t: "n", v: 46022 + [0, 365, 730, 1096][i], z: "m/d/yyyy" }));
    is(read(wb).revenue, [1000, 1100, 1200, 1300]); // no A/E marks and under six years: all forecast
  });
  await test("unmarked years: several past years are history", () => {
    const y0 = new Date().getFullYear() - 3, yrs = [0, 1, 2, 3, 4, 5, 6].map((i) => y0 + i), rev = [70, 80, 90, 100, 110, 120, 130];
    const m = read({ DCF: [["", ...yrs], ["Revenue", ...rev], ["Free cash flow", ...rev.map((x) => x / 10)], ["WACC", 0.09], ["Terminal growth", 0.02], ["Shares", 10]] });
    is([m.base, m.revenue], [90, [100, 110, 120, 130]]);
  });
  await test("no actual year: starting revenue is estimated, not zero", () => {
    const m = read({ DCF: [["", "2026E", "2027E", "2028E"], ["Revenue", 110, 121, 133.1], ["FCF margin", 0.1, 0.1, 0.1], ["WACC", 0.09], ["Terminal growth", 0.02], ["Shares", 10]] });
    near(m.base, 100, 1e-6); near(m.growth[0], 0.1, 1e-9); yes(m.notes.some((n) => /No actual/.test(n)), "no note");
  });
  await test("no year header: revenue and cash flow stay lined up", () => {
    const m = read({ DCF: [["Revenue", 100, 110, 121], ["Free cash flow", 9, 11, 12.1], ["WACC", 0.09]] });
    is([m.base, m.revenue, m.fcf], [100, [110, 121], [11, 12.1]]);
  });
  await test("cash-flow-only sheet with a negative year", () => {
    const m = read({ DCF: [["", "2025A", "2026E", "2027E", "2028E"], ["Free cash flow", -20, 10, 50, 60], ["WACC", 0.09], ["Terminal growth", 0.02], ["Shares", 10], ["Net debt", 0]] });
    is(m.growth.map((g) => +g.toFixed(3)), [0, 4, 0.2]); yes(E.value(DL.oddsNormalize(m)) > 0, "no value");
  });
  await test("operating-margin cases are scaled to cash margins", () => {
    const rows = base.concat([[], ["", "Bear", "Base", "Bull"], ["Revenue growth", 0.02, 0.09, 0.12], ["EBIT margin", 0.15, 0.2, 0.25]]);
    const m = read({ DCF: rows }); near(m.cases.bear.margin, 0.075, 1e-3); near(m.cases.bull.margin, 0.125, 1e-3);
  });
  await test("ticker from the file name prefers capitals", () => is(read({ DCF: base.slice(1) }, "All in model UNP.xlsx").ticker, "UNP"));
  await test("sample files", async () => {
    const get = async (f) => DL.oddsNormalize(DL.parse.buffer(await (await fetch("../samples/" + f)).arrayBuffer(), f).model);
    const dy = await get("Sample_DCF_DY.xlsx"); near(E.value(dy), dy.sheetValue, 1e-6, "DY rebuild vs sheet");
    near(E.value(await get("Sample_DCF_UNP.csv")), 166.61989228504552, 1e-6, "UNP");
  });

  /* ---- edits, units, links ---- */
  const mk = () => DL.oddsNormalize(read({ DCF: base }));
  await test("editing starting revenue changes the value", () => { const m = mk(), v = E.value(m) + m.netDebt / m.shares; O.applyEdit(m, "base", m.base * 2); near((E.value(m) + m.netDebt / m.shares) / v, 2, 1e-9); });
  await test("editing growth or margin matches the engine's own shift", () => {
    let m = mk(), want = E.value(m, { dg: 0.01 }); O.applyEdit(m, "growth", E.mean(m.growth) + 0.01); near(E.value(m), want, 1e-6);
    m = mk(); want = E.value(m, { dm: 0.02 }); O.applyEdit(m, "margin", E.mean(m.margin) + 0.02); near(E.value(m), want, 1e-6);
  });
  await test("zero or negative shares are refused", () => { const m = mk(), s = m.shares; O.applyEdit(m, "shares", 0); is(m.shares, s); });
  await test("typing the ticker re-matches the units", () => {
    DL.data.fund = { companies: { UNP: { rev_ttm: 1000e3, shares: 10e3 } } };
    let m = read({ DCF: base.filter((r) => r[0] !== "Ticker" && r[0] !== "($ in millions)") }); m = DL.oddsNormalize(m); is(m.base, 1e9);
    m = O.setTicker(m, "UNP"); is([m.base, m.shares], [1e6, 1e4]); DL.data.fund = null;
  });
  await test("share message gives the direction of the change", () => {
    DL.data.fund = { companies: { UNP: { shares: 11e6 } } };
    const c = O.realityCheck(mk()).find((x) => /Shares/.test(x.what)); DL.data.fund = null;
    yes(/by -9%/.test(c.text), c.text);
  });
  await test("mismatched debt and cash dates are not offered as a fix", () => {
    DL.data.fund = { companies: { UNP: { net_debt: 900e6, debt: 1e9, cash: 1e8, debt_asof: "2022-12-31", cash_asof: "2026-09-30", mcap: 1e9 } } };
    const c = O.realityCheck(mk()).find((x) => /debt/i.test(x.what)); DL.data.fund = null; yes(c && !c.fix && c.kind === "info", "should be info without a fix");
  });
  await test("links round-trip and damaged ones are refused", () => {
    const m = mk(); is(DL.decode(DL.encode([m]))[0].growth, m.growth); yes(O.usable(m), "good model refused");
    is(DL.decode("%%%"), null); [null, {}, { growth: "abc", base: 1 }, { ...m, notes: "x" }, { ...m, fcf: "x" }].forEach((x) => yes(!O.usable(x), "bad model accepted"));
  });
  await test("market clock: holidays, early closes, daylight saving", () => {
    const at = (s) => DL.clock.isOpen(Date.parse(s));
    is([at("2026-12-24T17:59:00Z"), at("2026-12-24T18:01:00Z"), at("2026-12-25T16:00:00Z"), at("2026-07-06T13:31:00Z"), at("2026-12-22T13:31:00Z"), at("2026-12-22T14:31:00Z")], [true, false, false, true, false, true]);
  });

  const bad = res.filter((r) => !r.ok);
  window.TEST_RESULT = { total: res.length, failed: bad };
  document.querySelector("#sum").textContent = `${res.length - bad.length} of ${res.length} passed`;
  document.querySelector("#out").innerHTML = res.map((r) => `<li class="${r.ok ? "" : "bad"}">${r.ok ? "ok" : "FAILED"}: ${DL.esc(r.name)}${r.ok ? "" : " - " + DL.esc(r.why)}</li>`).join("");
})();
