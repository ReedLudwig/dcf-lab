/* DCF Lab - the DCF engine: value, 5,000-run Monte Carlo, implied growth, reverse DCF.
   All money in US dollars, shares as a count (the reader converts sheet units first).

   A model:
   { base: number (revenue or FCF in the last actual year), baseType: "revenue"|"fcf",
     growth: [g1..gN], margin: [m1..mN] (FCF margin, revenue models only),
     fcf: [f1..fN] (optional explicit base-case free cash flows),
     wacc, tg, shares, netDebt,
     cases: { bear: {growth, margin, wacc, tg}, bull: {...} }   (averages; optional) }
*/
"use strict";
(() => {
  const DL = window.DL;
  const E = (DL.dcf = {});
  const mean = (a) => (a && a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  E.mean = mean;

  /* Base-case cash flows, shifted by dg (added to every year's growth) and dm (added
     to every year's FCF margin). Works for revenue models and FCF-only models. */
  E.cashFlows = (m, dg, dm) => {
    dg = dg || 0; dm = dm || 0;
    const N = m.growth.length;
    const out = [];
    if (m.fcf && m.fcf.length === N && m.fcf.every(DL.isNum)) {
      // explicit FCFs: scale by the growth shift (compounded) and the margin shift
      let k = 1;
      for (let t = 0; t < N; t++) {
        const g1 = 1 + m.growth[t];
        if (g1 !== 0) k *= (g1 + dg) / g1;
        const mt = m.margin && DL.isNum(m.margin[t]) && m.margin[t] !== 0 ? (m.margin[t] + dm) / m.margin[t] : 1;
        out.push(m.fcf[t] * k * mt);
      }
      return out;
    }
    let level = m.base;
    for (let t = 0; t < N; t++) {
      level *= 1 + m.growth[t] + dg;
      out.push(m.baseType === "revenue" ? level * (m.margin[t] + dm) : level);
    }
    return out;
  };

  /* Value per share. Returns NaN when the inputs can't produce a value (e.g. rate <= growth). */
  E.value = (m, s) => {
    s = s || {};
    const w = s.wacc != null ? s.wacc : m.wacc;
    const tg = s.tg != null ? s.tg : m.tg;
    if (!(w > tg + 0.001) || !(m.shares > 0)) return NaN;
    const f = E.cashFlows(m, s.dg, s.dm);
    let pv = 0;
    for (let t = 0; t < f.length; t++) pv += f[t] / Math.pow(1 + w, t + 1);
    const last = f[f.length - 1];
    const tv = (last * (1 + tg)) / (w - tg);
    pv += tv / Math.pow(1 + w, f.length);
    const equity = pv - (m.netDebt || 0);
    return equity / m.shares;
  };

  /* Seeded random numbers so the same DCF always shows the same odds (and shared links match). */
  E.rng = (seedStr) => {
    let h = 1779033703 ^ seedStr.length;
    for (let i = 0; i < seedStr.length; i++) { h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let spare = null;
    next.normal = () => {
      if (spare != null) { const s = spare; spare = null; return s; }
      let u, v, r;
      do { u = next() * 2 - 1; v = next() * 2 - 1; r = u * u + v * v; } while (r >= 1 || r === 0);
      const k = Math.sqrt((-2 * Math.log(r)) / r);
      spare = v * k;
      return u * k;
    };
    return next;
  };

  /* How far each input may move. Bear/bull become the 10th/90th percentile of a
     split normal (so ~80% of runs stay inside the analyst's own range). Without cases
     we use standard ranges and say so. */
  const Z90 = 1.2816;
  E.ranges = (m) => {
    const g = mean(m.growth), mg = m.margin && m.margin.length ? mean(m.margin) : null;
    const bear = (m.cases && m.cases.bear) || {}, bull = (m.cases && m.cases.bull) || {};
    const r = {}, used = [];
    const one = (key, base, lowVal, highVal, fallbackDown, fallbackUp, higherIsGood) => {
      let down, up, from = "your bear/bull cases";
      // "down" = distance toward the bad case, "up" = toward the good case
      if ((DL.isNum(lowVal) || DL.isNum(highVal)) && DL.isNum(base)) {
        down = DL.isNum(lowVal) ? Math.abs(base - lowVal) : 0;
        up = DL.isNum(highVal) ? Math.abs(highVal - base) : 0;
        if (!(down > 0)) down = fallbackDown; // a case that doesn't move this input
        if (!(up > 0)) up = fallbackUp;
      } else { down = fallbackDown; up = fallbackUp; from = "a standard range (no bear/bull found)"; }
      r[key] = { base, sdDown: down / Z90, sdUp: up / Z90, higherIsGood, from, low: higherIsGood ? base - down : base + down, high: higherIsGood ? base + up : base - up };
      used.push(from);
    };
    one("growth", g, bear.growth, bull.growth, 0.03, 0.03, true);
    if (mg != null) one("margin", mg, bear.margin, bull.margin, Math.max(0.01, Math.abs(mg) * 0.15), Math.max(0.01, Math.abs(mg) * 0.15), true);
    one("wacc", m.wacc, bear.wacc, bull.wacc, 0.01, 0.01, false);
    one("tg", m.tg, bear.tg, bull.tg, 0.005, 0.005, true);
    r.fromCases = used.some((u) => u.startsWith("your"));
    return r;
  };

  const draw = (rnd, rg) => {
    const z = rnd.normal();
    const good = z >= 0;
    const dist = Math.abs(z) * (good ? rg.sdUp : rg.sdDown);
    const sign = rg.higherIsGood ? (good ? 1 : -1) : (good ? -1 : 1);
    return rg.base + sign * dist;
  };

  E.simulate = (m, price, nRuns, seed) => {
    const N = nRuns || 5000;
    const rnd = E.rng(seed || "dcf");
    const rg = E.ranges(m);
    const gBase = mean(m.growth), mBase = rg.margin ? rg.margin.base : 0;
    const vals = [];
    let bad = 0;
    for (let i = 0; i < N; i++) {
      const g = draw(rnd, rg.growth);
      const mm = rg.margin ? draw(rnd, rg.margin) : mBase;
      let w = draw(rnd, rg.wacc);
      let tg = draw(rnd, rg.tg);
      w = Math.max(w, 0.02);
      if (tg > w - 0.01) tg = w - 0.01; // forever-growth can't beat the discount rate
      const v = E.value(m, { dg: g - gBase, dm: rg.margin ? mm - mBase : 0, wacc: w, tg });
      if (DL.isNum(v)) vals.push(v); else bad++;
    }
    vals.sort((a, b) => a - b);
    const q = (p) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] : NaN);
    const above = DL.isNum(price) ? vals.filter((v) => v > price).length : null;
    return { values: vals, n: vals.length, bad, p10: q(0.1), p50: q(0.5), p90: q(0.9),
      probAbove: above == null || !vals.length ? null : above / vals.length, ranges: rg };
  };

  /* Growth today's price implies: shift every year's growth by the same amount until the
     base-case value equals the price. Returns the implied average growth or null. */
  E.impliedGrowth = (m, price) => {
    if (!DL.isNum(price) || price <= 0) return null;
    const g0 = mean(m.growth);
    const f = (dg) => E.value(m, { dg }) - price;
    let lo = -0.6, hi = 1.5, flo = f(lo), fhi = f(hi);
    if (!DL.isNum(flo) || !DL.isNum(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2, fm = f(mid);
      if (!DL.isNum(fm)) return null;
      if (fm * flo <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    }
    return g0 + (lo + hi) / 2;
  };

  /* What a reverse DCF should compare. Reported free cash flow is after interest, so it
     belongs to shareholders only; the whole business (enterprise value) also pays lenders.
     - Most companies: add back after-tax interest and compare with enterprise value.
     - Banks, insurers and brokers: interest is a running cost, so compare free cash flow
       with market value.
     - No interest figure but real net debt: compare with market value too, rather than
       set cash flow after interest against debt as well. */
  E.TAX = 0.21; // US federal corporate rate
  E.reverseInputs = (co, sector) => {
    if (!co || !DL.isNum(co.fcf_ttm)) return { cash: null, target: null, basis: null };
    const equity = { cash: co.fcf_ttm, target: DL.isNum(co.mcap) ? co.mcap : null, basis: "equity", addBack: 0 };
    if (sector === "Financials" || !DL.isNum(co.net_debt) || !DL.isNum(co.mcap)) return equity;
    if (!DL.isNum(co.interest)) return co.net_debt > 0 ? equity : { cash: co.fcf_ttm, target: co.mcap + co.net_debt, basis: "firm", addBack: 0 };
    const addBack = Math.max(0, co.interest) * (1 - E.TAX);
    return { cash: co.fcf_ttm + addBack, target: co.mcap + co.net_debt, basis: "firm", addBack };
  };

  /* Reverse DCF for the Market check: yearly cash-flow growth for `years` that makes the
     present value of cash flows equal the target value, at required return r. */
  E.reverse = (fcf0, ev, r, tg, years) => {
    years = years || 10;
    if (!DL.isNum(fcf0) || !DL.isNum(ev) || !DL.isNum(r)) return { g: null, why: "missing numbers" };
    if (fcf0 <= 0) return { g: null, why: "free cash flow is negative, so no growth rate makes the math work" };
    if (ev <= 0) return { g: null, why: "the company holds more cash than its market value plus debt" };
    if (!(r > tg + 0.001)) return { g: null, why: "required return is not above terminal growth" };
    const pv = (g) => {
      let s = 0, f = fcf0;
      for (let t = 1; t <= years; t++) { f *= 1 + g; s += f / Math.pow(1 + r, t); }
      return s + (f * (1 + tg)) / (r - tg) / Math.pow(1 + r, years);
    };
    let lo = -0.5, hi = 1.0;
    if (pv(lo) > ev) return { g: lo, why: "price implies shrinking faster than -50% a year", floor: true };
    if (pv(hi) < ev) return { g: hi, why: "price implies more than 100% a year", cap: true };
    for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (pv(mid) < ev) lo = mid; else hi = mid; }
    return { g: (lo + hi) / 2 };
  };
})();
