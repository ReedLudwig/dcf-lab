/* DCF Lab - reads a DCF spreadsheet in the browser (SheetJS) and finds its key inputs.
   Nothing is uploaded: the file is read from memory and only the numbers are kept.

   Two paths:
   1. A "DCF_Lab" sheet (the research tool writes one): exact key/value rows.
   2. Any other DCF: label search ("Revenue", "WACC", "Terminal growth", "Diluted
      shares", "Net debt", ...) plus a year header row (2025A, 2026E...) to tell actual
      years from forecast years, plus Bear/Base/Bull columns or sheets if present.
   Returns raw sheet numbers and unit hints; odds.js converts units with company data. */
"use strict";
(() => {
  const DL = window.DL;
  const P = (DL.parse = {});
  const MAX_ROWS = 400, MAX_COLS = 60;

  const norm = (s) => String(s).toLowerCase().replace(/[–—]/g, "-").replace(/[:*]/g, "").replace(/\s+/g, " ").trim();

  const MULT = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 };
  /* Text like "8.5%", "$1,234.5", "(120)", "1.2x", "$1.1B" -> {v, pct, mult}.
     mult (1e3/1e6/1e9) means the cell states its own unit. */
  const parseText = (s) => {
    const t = String(s).trim();
    const m = t.match(/^\(?\s*-?\$?\s*-?[\d,]*\.?\d+\s*(%|x|mm|m|bn|b|k)?\s*\)?$/i);
    if (!m) return null;
    const neg = /^\(.*\)$/.test(t) || /-/.test(t.replace(/^\(|\)$/g, "").split(/\d/)[0]);
    const num = parseFloat(t.replace(/[^\d.]/g, ""));
    if (!Number.isFinite(num)) return null;
    const suf = (m[1] || "").toLowerCase();
    let v = neg ? -num : num;
    if (suf === "%") return { v: v / 100, pct: true };
    return { v, pct: false, mult: MULT[suf] || null };
  };

  /* Sheet -> grid of cells {v, n (number or null), pct, addr} */
  const gridOf = (ws, name) => {
    const ref = ws["!ref"];
    if (!ref) return { name, rows: [], missingCalc: 0 };
    const R = XLSX.utils.decode_range(ref);
    const rows = [];
    let missingCalc = 0;
    for (let r = R.s.r; r <= Math.min(R.e.r, R.s.r + MAX_ROWS); r++) {
      const row = [];
      for (let c = R.s.c; c <= Math.min(R.e.c, R.s.c + MAX_COLS); c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (!cell) { row[c] = null; continue; }
        if (cell.f && cell.v === undefined) missingCalc++;
        let n = null, pct = false, mult = null, year = null;
        if (cell.t === "n" && Number.isFinite(cell.v)) {
          n = cell.v; pct = /%/.test(cell.z || "") || /%$/.test(cell.w || "");
          // a real Excel date in a header (12/31/2026, Dec-26)
          if (!pct && cell.v > 32000 && cell.v < 74000 && XLSX.SSF.is_date(cell.z || "")) { const d = XLSX.SSF.parse_date_code(cell.v); if (d) { year = d.y; n = null; } }
          else if (/^(FY)?\d{4}\s*[AE]$/i.test((cell.w || "").trim())) year = cell.w.trim(); // 2026 formatted to show as 2026E
        } else if (cell.t === "s") { const p = parseText(cell.v); if (p) { n = p.v; pct = p.pct; mult = p.mult; } }
        row[c] = { v: cell.v, n, pct, mult, year, addr, text: cell.t === "s" && !parseText(cell.v) ? String(cell.v) : null };
      }
      rows.push(row);
    }
    return { name, rows, missingCalc };
  };

  /* ---------- the research tool's DCF_Lab sheet ---------- */
  const readLabSheet = (g) => {
    const kv = {};
    g.rows.forEach((row) => {
      const key = row[0] && row[0].v != null ? norm(row[0].v) : null;
      if (!key) return;
      const vals = row.slice(1).filter((c) => c && c.v !== null && c.v !== undefined && c.v !== "");
      kv[key] = { vals: vals.map((c) => (c.n != null ? c.n : c.v)), addr: row[0].addr };
    });
    const num = (k) => { const e = kv[k]; return e && DL.isNum(e.vals[0]) ? e.vals[0] : null; };
    const arr = (k) => { const e = kv[k]; return e ? e.vals.filter(DL.isNum) : []; };
    if (!kv.ticker && !kv.wacc) return null;
    const m = {
      ticker: kv.ticker ? String(kv.ticker.vals[0] || "").toUpperCase() : null,
      baseType: kv.base_type ? String(kv.base_type.vals[0]).toLowerCase() : "revenue",
      base: num("base_value"), growth: arr("growth"), margin: arr("fcf_margin"), fcf: arr("fcf"),
      years: arr("years"), wacc: num("wacc"), tg: num("tg"), shares: num("shares"), netDebt: num("net_debt"),
      sheetValue: num("value_per_share"), sheetPrice: num("price"),
      moneyUnit: num("units") || 1e6, shareUnit: num("share_units") || 1e6,
      cases: {}, found: {}, notes: ["Read from the research tool's DCF_Lab sheet"],
      lab: { prob: num("odds_prob_above"), runs: num("odds_runs") },
    };
    ["bear", "bull"].forEach((c) => {
      const o = {};
      ["growth", "margin", "wacc", "tg"].forEach((k) => { const v = num(`${c}_${k}`); if (v != null) o[k] = v; });
      if (Object.keys(o).length) m.cases[c] = o;
    });
    Object.keys(kv).forEach((k) => (m.found[k] = `${g.name}!${kv[k].addr}`));
    if (m.fcf.length !== m.growth.length) m.fcf = [];
    if (m.margin.length !== m.growth.length) m.margin = m.baseType === "revenue" ? new Array(m.growth.length).fill(mean(m.margin) || 0.1) : [];
    return m;
  };
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

  /* ---------- generic label search ---------- */
  const NOT_GROWTH = /terminal|perpetu|long.?term|eps|dividend|share/;
  const PATTERNS = {
    ticker: (s) => /^(ticker|symbol|stock ticker|ticker symbol)$/.test(s),
    revenue: (s) => /^(total |net )?(revenue|revenues|sales|net sales|total net sales|net revenue|net revenues)( \(.*\))?$/.test(s),
    growth: (s) => /((revenue|sales).*(growth|% ?chg|change|y\/?o\/?y))|^(revenue |sales )?growth( rate)?( \(.*\))?( %)?$|^% growth|^y\/?o\/?y( growth)?/.test(s) && !NOT_GROWTH.test(s),
    fcfGrowth: (s) => /(fcf|free cash flow).*growth/.test(s) && !NOT_GROWTH.test(s),
    fcf: (s) => /^(unlevered |levered )?free cash flows?( to (the )?firm)?( \(.*\))?$|^u?fcf( \(.*\))?$|^fcff$/.test(s),
    fcfMargin: (s) => /(fcf|free cash flow) margin/.test(s),
    ebitMargin: (s) => /^(ebit|operating) margin/.test(s),
    tax: (s) => /tax rate/.test(s),
    wacc: (s) => /^wacc|discount rate|cost of capital|required (rate of )?return|weighted average cost/.test(s) && !/terminal/.test(s),
    tg: (s) => /terminal (growth|value growth|fcf growth|rate)|perpetu(al|ity) growth|long.?term growth|^tgr$|^terminal g$|^gordon/.test(s),
    shares: (s) => /^(fully )?(diluted )?(shares|share count|shares outstanding|weighted average shares|diluted shares outstanding)( outstanding)?( \(.*\))?$|^shares o\/?s|^diluted shares/.test(s) && !/price|per share|value/.test(s),
    netDebt: (s) => /^(less:? )?net debt( \(cash\))?( \(.*\))?$/.test(s),
    debt: (s) => /^(less:? )?(total )?debt( \(.*\))?$/.test(s),
    cash: (s) => /^(plus:? |add:? |less:? )?cash( (and|&) (cash )?equivalents)?( (and|&) (st|short.?term) investments)?( \(.*\))?$/.test(s),
    value: (s) => /(implied|intrinsic|target|fair|dcf|estimated) (share )?(value|price)( per share)?|^value per share|^price target|^target price|equity value per share/.test(s),
    price: (s) => /^(current|share|stock|last|today'?s) (share )?price|^price( per share)?$|^current share price/.test(s),
  };
  const PCT_KEYS = new Set(["growth", "fcfGrowth", "fcfMargin", "ebitMargin", "tax", "wacc", "tg"]);
  const asRate = (c) => (c.pct ? c.n : Math.abs(c.n) > 1 && Math.abs(c.n) <= 100 ? c.n / 100 : c.n);
  /* A whole row of rates shares one unit: in "12, 8, 0.9" the 0.9 is 0.9%, not 90%. */
  const asRates = (cells) => {
    const plain = cells.filter((c) => !c.pct);
    const whole = plain.some((c) => Math.abs(c.n) > 1) && plain.every((c) => Math.abs(c.n) <= 100);
    return cells.map((c) => (c.pct ? c.n : whole ? c.n / 100 : c.n));
  };

  const yearOf = (cell) => {
    if (!cell) return null;
    if (typeof cell.year === "number") return { y: cell.year, est: null };
    if (!cell.year && cell.n != null && Number.isInteger(cell.n) && cell.n >= 1990 && cell.n <= 2100 && !cell.pct) return { y: cell.n, est: null };
    if (!cell.year && typeof cell.v === "number") return null; // 10, 11, 12 are numbers, not 2010-2012
    const s = String(cell.year || (cell.v == null ? "" : cell.v)).trim();
    const m = s.match(/^(?:fy|cy)?\s*'?(\d{4}|\d{2})\s*([aefpb]|est\.?|act\.?|proj\.?|forecast)?$/i);
    if (!m) return null;
    let y = +m[1];
    if (y < 100) y += 2000;
    if (y < 1990 || y > 2100) return null;
    const suf = (m[2] || "").toLowerCase();
    return { y, est: suf ? !/^a|act/.test(suf) : null };
  };

  const findYearHeader = (g) => {
    let best = null;
    g.rows.forEach((row, ri) => {
      const cols = [];
      row.forEach((c, ci) => { const y = yearOf(c); if (y) cols.push({ ci, ...y }); });
      if (cols.length >= 3 && (!best || cols.length > best.cols.length)) {
        // years must increase left to right
        if (cols.every((c, i) => i === 0 || c.y > cols[i - 1].y)) best = { ri, cols };
      }
    });
    if (!best) return null;
    const flagged = best.cols.some((c) => c.est !== null);
    let proj = best.cols.filter((c) => (flagged ? c.est === true : true));
    let actual = flagged ? best.cols.filter((c) => c.est === false) : [];
    let guessed = false;
    if (!flagged && best.cols.length >= 6) {
      // no A/E marks: years before this one are history when there are several of them
      // and at least three years are left to forecast; otherwise only the first is
      const past = best.cols.filter((c) => c.y < new Date().getFullYear());
      const cut = past.length >= 2 && best.cols.length - past.length >= 3 ? past.length : 1;
      actual = best.cols.slice(0, cut); proj = best.cols.slice(cut);
      guessed = cut > 1;
    }
    return { ri: best.ri, proj, actual, flagged, guessed };
  };

  const labelOf = (row) => {
    for (let c = 0; c < Math.min(row.length, 8); c++) {
      const cell = row[c];
      if (cell && cell.text) return { s: norm(cell.text), ci: c, addr: cell.addr, raw: cell.text };
    }
    return null;
  };

  const unitHint = (text) => {
    const s = norm(text);
    if (/billion|\$ ?bn\b|\(bn\)|in \$b\b/.test(s)) return 1e9;
    if (/million|\$ ?mm\b|\(mm\)|\$m\b|\(\$m\)|\(m\)|in mm|\bmn\b/.test(s)) return 1e6;
    if (/thousand|000s|\$000|\(000\)|\$ ?k\b|\(k\)/.test(s)) return 1e3;
    return null;
  };

  const scanSheet = (g, isCaseSheet) => {
    const yh = findYearHeader(g);
    const hits = {};
    let moneyUnit = null, shareUnit = null, tickerGuess = null;
    const caseCols = []; // rows with Bear/Base/Bull headers
    g.rows.forEach((row, ri) => {
      // units and ticker hints anywhere
      row.forEach((c) => {
        if (c && c.text) {
          const u = unitHint(c.text);
          if (u && !moneyUnit) moneyUnit = u;
          const tm = c.text.match(/\b(?:NYSE|NASDAQ|Nasdaq|NYSEAMERICAN|TSX)\s*:\s*([A-Z.\-]{1,6})\b|\b([A-Z]{1,5}(?:[.\-][A-Z])?) (?:US|UN|UW|UQ) Equity\b/);
          if (tm && !tickerGuess) tickerGuess = (tm[1] || tm[2]).replace(".", "-");
        }
      });
      const marks = {};
      row.forEach((c, ci) => { if (c && c.text) { const s = norm(c.text); if (/^bear( case)?$|^downside( case)?$|^low( case)?$/.test(s)) marks.bear = ci; if (/^base( case)?$|^mid( case)?$/.test(s)) marks.base = ci; if (/^bull( case)?$|^upside( case)?$|^high( case)?$/.test(s)) marks.bull = ci; } });
      if (marks.bear != null && marks.bull != null) caseCols.push({ ri, ...marks });

      const lab = labelOf(row);
      if (!lab) return;
      for (const [key, test] of Object.entries(PATTERNS)) {
        if (!test(lab.s)) continue;
        if (key === "ticker") {
          const v = row.slice(lab.ci + 1).find((c) => c && c.v != null && String(c.v).trim());
          if (v) (hits.ticker = hits.ticker || []).push({ text: String(v.v).trim().toUpperCase(), addr: v.addr, ri });
          continue;
        }
        const nums = [];
        for (let c = lab.ci + 1; c < row.length; c++) if (row[c] && row[c].n != null) nums.push({ ...row[c], ci: c });
        if (!nums.length) {
          // value just below the label
          const below = g.rows[ri + 1] && g.rows[ri + 1][lab.ci];
          if (below && below.n != null) nums.push({ ...below, ci: lab.ci });
        }
        if (!nums.length) continue;
        if ((key === "shares" || key === "netDebt" || key === "debt" || key === "cash") && unitHint(lab.raw)) {
          if (key === "shares") shareUnit = unitHint(lab.raw); else if (!moneyUnit) moneyUnit = unitHint(lab.raw);
        }
        (hits[key] = hits[key] || []).push({ ri, label: lab.raw, addr: lab.addr, nums });
      }
    });
    return { g, yh, hits, moneyUnit, shareUnit, tickerGuess, caseCols, isCaseSheet };
  };

  /* Pick numbers out of a hit: projections (by year header) or the first number. */
  const series = (scan, hit, key) => {
    const convAll = (cs) => (PCT_KEYS.has(key) ? asRates(cs) : cs.map((c) => c.n));
    if (scan.yh && scan.yh.proj.length) {
      const byCol = new Map(hit.nums.map((c) => [c.ci, c]));
      const proj = scan.yh.proj.map((p) => byCol.get(p.ci)).filter(Boolean);
      const lastActualCol = scan.yh.actual.length ? scan.yh.actual[scan.yh.actual.length - 1].ci
        : scan.yh.proj[0].ci - 1;
      const a = byCol.get(lastActualCol);
      if (proj.length >= 2) return { proj: convAll(proj), base: a ? convAll([a].concat(proj))[0] : null };
    }
    return { proj: convAll(hit.nums), base: null, noHeader: true };
  };
  // without a year header a row may still include the starting year; keep the forecast part
  const tail = (s, n) => (s.noHeader && s.proj.length === n + 1 ? s.proj.slice(1) : s.proj);
  const scalar = (hit, key) => { const c = hit.nums[0]; return PCT_KEYS.has(key) ? asRate(c) : c.n; };

  const bestHit = (scans, key, wantSeries) => {
    let best = null;
    scans.forEach((sc) => (sc.hits[key] || []).forEach((h) => {
      const score = (wantSeries ? h.nums.length * 10 : 0) + (/dcf|valuation|model|base|output|summary/i.test(sc.g.name) ? 5 : 0) - h.ri * 0.001 - (sc.isCaseSheet ? 50 : 0);
      if (!best || score > best.score) best = { score, h, sc };
    }));
    return best;
  };

  const buildModel = (scans, filename) => {
    const m = { growth: [], margin: [], fcf: [], cases: {}, found: {}, notes: [] };
    const where = (b) => `${b.sc.g.name}!${b.h.addr}`;
    const usable = scans.filter((s) => !s.isCaseSheet);
    const main = usable.length ? usable : scans;

    // ticker
    const tk = main.flatMap((s) => s.hits.ticker || [])[0];
    m.ticker = tk ? tk.text.replace(/\s+(US|UN|UW|UQ)?\s*EQUITY$/i, "").replace(".", "-") : (main.map((s) => s.tickerGuess).find(Boolean) || null);
    if (tk) m.found.ticker = `${tk.addr}`;
    if (!m.ticker && filename) {
      let parts = filename.replace(/\.[^.]+$/, "").split(/[^A-Za-z.\-]+/).filter(Boolean);
      const caps = parts.filter((p) => p === p.toUpperCase()); // "All in model UNP": UNP, not ALL
      if (caps.length) parts = caps.concat(parts);
      const hit = parts.map((p) => p.toUpperCase().replace(".", "-")).find((p) => DL.data.sectors[p] && !/^(DCF|MODEL|FINAL|V\d)$/.test(p));
      if (hit) { m.ticker = hit; m.found.ticker = "file name"; }
    }

    const rev = bestHit(main, "revenue", true), fcf = bestHit(main, "fcf", true), gr = bestHit(main, "growth", true);
    const fgr = bestHit(main, "fcfGrowth", true), fm = bestHit(main, "fcfMargin", true), em = bestHit(main, "ebitMargin", true);
    const revS = rev && series(rev.sc, rev.h, "revenue");
    let fcfS = fcf && series(fcf.sc, fcf.h, "fcf");
    let growth = gr ? series(gr.sc, gr.h, "growth").proj : null;

    if (revS && revS.proj.length >= 2) {
      m.baseType = "revenue";
      m.found.revenue = where(rev);
      let proj = revS.proj, base = revS.base;
      if (revS.noHeader) {
        if (growth && proj.length === growth.length + 1) { base = proj[0]; proj = proj.slice(1); }
        else if (growth && growth.length === proj.length) base = proj[0] / (1 + growth[0]);
        else { base = proj[0]; proj = proj.slice(1); }
        // the cash-flow row starts in the same column, so drop its first year too
        if (fcfS && fcfS.noHeader && fcfS.proj.length === proj.length + 1) fcfS = { ...fcfS, proj: fcfS.proj.slice(1) };
      }
      if (!DL.isNum(base) && growth && growth.length >= proj.length) base = proj[0] / (1 + growth[0]);
      if (!DL.isNum(base) || base === 0) {
        // no actual year in the sheet: assume year one grows like year two
        const g2 = proj[0] ? proj[1] / proj[0] - 1 : 0;
        base = proj[0] / (1 + g2);
        m.notes.push(`No actual (last reported) year found, so year one is assumed to grow like year two (${DL.pct(g2)}). Check the starting revenue.`);
      }
      if (rev.sc.yh && rev.sc.yh.guessed) m.notes.push(`Years aren't marked actual or estimate, so everything before ${rev.sc.yh.proj[0].y} is read as history`);
      m.base = base;
      m.revenue = proj;
      if (!growth || growth.length !== proj.length) {
        growth = proj.map((v, i) => v / (i === 0 ? base : proj[i - 1]) - 1);
        m.notes.push("Growth worked out from the revenue row");
      } else m.found.growth = where(gr);
      m.growth = growth;
      // FCF margin: from FCF / revenue if both rows exist, else a margin row
      if (fcfS && fcfS.proj.length === proj.length) {
        m.fcf = fcfS.proj;
        m.margin = fcfS.proj.map((f, i) => f / proj[i]);
        m.found.fcf = where(fcf);
      } else if (fm) {
        const s = tail(series(fm.sc, fm.h, "fcfMargin"), proj.length);
        m.margin = proj.map((_, i) => (DL.isNum(s[i]) ? s[i] : s[s.length - 1]));
        m.found.margin = where(fm);
      } else if (em) {
        const s = tail(series(em.sc, em.h, "ebitMargin"), proj.length);
        const tx = bestHit(main, "tax", false);
        const tax = tx ? scalar(tx.h, "tax") : 0.21;
        m.margin = proj.map((_, i) => (DL.isNum(s[i]) ? s[i] : s[s.length - 1]) * (1 - tax));
        m.found.margin = where(em);
        m.notes.push(`No free cash flow row, so FCF margin = operating margin x (1 - ${DL.pct(tax, 0)} tax); assumes spending on equipment roughly equals depreciation`);
      } else {
        m.margin = proj.map(() => 0.1);
        m.notes.push("No free cash flow or margin row found - assumed a 10% FCF margin. Edit it below.");
        m.guessed = ["margin"];
      }
    } else if (fcfS && fcfS.proj.length >= 2) {
      m.baseType = "fcf";
      m.found.fcf = where(fcf);
      let proj = fcfS.proj, base = fcfS.base;
      if (fcfS.noHeader) { base = proj[0]; proj = proj.slice(1); }
      m.fcf = proj;
      const fg = fgr ? series(fgr.sc, fgr.h, "fcfGrowth").proj : growth;
      if (fg && fg.length === proj.length) { m.growth = fg; if (fgr) m.found.growth = where(fgr); }
      else {
        let flat = false;
        m.growth = proj.map((v, i) => {
          const prev = i === 0 ? base : proj[i - 1];
          if (prev > 0 && v > 0) return v / prev - 1;
          flat = true; // a growth rate means nothing when cash flow is negative or missing
          return 0;
        });
        if (flat) m.notes.push("Some years have no meaningful growth rate (negative or missing cash flow), so those show 0%. The cash flows themselves are used as given.");
      }
      m.base = DL.isNum(base) ? base : proj[0] / (1 + m.growth[0]);
    } else {
      return null;
    }

    m.abs = {}; // numbers whose cell says its own unit ("$1.1B"): already in dollars / shares
    const sc = (key) => {
      const b = bestHit(main, key, false);
      if (!b) return null;
      m.found[key] = where(b);
      const c = b.h.nums[0];
      if (c.mult) { m.abs[key] = true; return c.n * c.mult; }
      return scalar(b.h, key);
    };
    m.wacc = sc("wacc");
    m.tg = sc("tg");
    m.shares = sc("shares");
    const nd = sc("netDebt");
    if (nd != null) {
      m.netDebt = nd;
      // "Less: net debt (1,100)" is a subtraction written as a negative, not net cash
      if (nd < 0 && /^\s*less\b/i.test(bestHit(main, "netDebt", false).h.label)) {
        m.netDebt = -nd;
        m.notes.push("The sheet subtracts net debt as a negative number, so it is read as debt. If the company really has net cash, enter it below with a minus sign.");
      }
    } else {
      const d = sc("debt"), c = sc("cash");
      if (d != null || c != null) {
        // debt and cash can state different units; bring both to dollars when either does
        const unit = (k) => (m.abs[k] ? 1 : m.abs.debt || m.abs.cash ? main.map((s) => s.moneyUnit).find(Boolean) || 1e6 : 1);
        m.netDebt = Math.abs(d || 0) * unit("debt") - Math.abs(c || 0) * unit("cash");
        if (m.abs.debt || m.abs.cash) m.abs.netDebt = true;
        m.notes.push(d == null ? "Only cash was found in the sheet, so net debt = minus cash" : c == null ? "Only debt was found in the sheet, so net debt = debt" : "Net debt = debt - cash from the sheet");
      }
    }
    m.sheetValue = sc("value");
    m.sheetPrice = sc("price");
    m.moneyUnit = main.map((s) => s.moneyUnit).find(Boolean) || null;
    m.shareUnit = main.map((s) => s.shareUnit).find(Boolean) || null;

    // ---- bear / bull: columns in one sheet, or separate sheets
    const caseOf = (sc, cols, which) => {
      const out = {};
      const col = cols[which];
      for (const key of ["growth", "fcfMargin", "ebitMargin", "wacc", "tg"]) {
        const h = (sc.hits[key] || []).filter((x) => x.ri > cols.ri && x.ri < cols.ri + 40)[0];
        if (!h) continue;
        const row = sc.g.rows[h.ri];
        const cell = row && row[col];
        if (cell && cell.n != null) {
          const k = key === "fcfMargin" || key === "ebitMargin" ? "margin" : key;
          if (out[k] != null) continue;
          const v = asRate(cell);
          if (key !== "ebitMargin") { out[k] = v; continue; }
          // the cases give operating margins but the model runs on cash margins: scale
          // them by the model's cash margin / the base case's operating margin
          const bc = cols.base != null ? row[cols.base] : null, base = bc && bc.n != null ? asRate(bc) : null;
          const own = mean((m.margin || []).filter(DL.isNum));
          if (base > 0 && own > 0) out[k] = (v * own) / base;
        }
      }
      return out;
    };
    for (const sc2 of scans) {
      if (sc2.caseCols.length) {
        const cols = sc2.caseCols[0];
        const bear = caseOf(sc2, cols, "bear"), bull = caseOf(sc2, cols, "bull");
        if (Object.keys(bear).length && Object.keys(bull).length) {
          m.cases = { bear, bull };
          if (cols.base != null) {
            const base = caseOf(sc2, cols, "base");
            if (base.growth != null && m.growth.length) m.caseBase = base;
          }
          m.found.cases = `${sc2.g.name} (Bear/Base/Bull columns)`;
          break;
        }
      }
    }
    if (!m.cases.bear) {
      const caseSheets = scans.filter((s) => s.isCaseSheet);
      const pickCase = (re) => caseSheets.find((s) => re.test(s.g.name));
      const one = (s) => {
        if (!s) return null;
        const o = {};
        const g = bestHit([s], "growth", true), w = bestHit([s], "wacc", false), t = bestHit([s], "tg", false);
        const r = bestHit([s], "revenue", true);
        if (g) o.growth = mean(series(s, g.h, "growth").proj.filter(DL.isNum));
        else if (r) { const rs = series(s, r.h, "revenue"); if (rs.proj.length > 1 && DL.isNum(rs.base)) o.growth = Math.pow(rs.proj[rs.proj.length - 1] / rs.base, 1 / rs.proj.length) - 1; }
        const f = bestHit([s], "fcfMargin", true); if (f) o.margin = mean(series(s, f.h, "fcfMargin").proj.filter(DL.isNum));
        if (w) o.wacc = scalar(w.h, "wacc");
        if (t) o.tg = scalar(t.h, "tg");
        return Object.keys(o).length ? o : null;
      };
      const bear = one(pickCase(/bear|down|low/i)), bull = one(pickCase(/bull|up|high/i));
      if (bear && bull) { m.cases = { bear, bull }; m.found.cases = "Bear / Bull sheets"; }
    }
    // case growth given as scalar applies to the average
    return m;
  };

  P.workbook = (wb, filename) => {
    const warnings = [];
    const grids = wb.SheetNames.map((n) => gridOf(wb.Sheets[n], n));
    const missing = grids.reduce((s, g) => s + g.missingCalc, 0);
    const lab = grids.find((g) => /^dcf[_ ]?lab/i.test(g.name));
    let m = lab ? readLabSheet(lab) : null;
    if (!m) {
      const scans = grids.map((g) => scanSheet(g, /\b(bear|bull|upside|downside)\b/i.test(g.name)));
      m = buildModel(scans, filename);
    }
    if (missing > 20 && (!m || !DL.isNum(m.wacc))) warnings.push(`${missing} formula cells have no saved values. Open the file in Excel, let it calculate, save, and drop it in again.`);
    if (!m) {
      warnings.push("Couldn't find a revenue or free cash flow row with forecast years. Rows named like 'Revenue' or 'Free cash flow' with year columns (2026E, 2027E...) work best.");
      return { model: null, warnings };
    }
    m.source = filename;
    // sanity: growth/margins must be numbers
    m.growth = m.growth.map((g) => (DL.isNum(g) ? g : 0));
    if (m.margin) m.margin = m.margin.map((x) => (DL.isNum(x) ? x : mean(m.margin.filter(DL.isNum)) || 0.1));
    return { model: m, warnings };
  };

  P.buffer = (buf, filename) => {
    if (!window.XLSX) throw new Error("The spreadsheet reader (SheetJS) didn't load. Check the internet connection and reload.");
    const wb = XLSX.read(buf, { type: "array", cellFormula: true, cellNF: true, cellText: true, raw: false });
    return P.workbook(wb, filename);
  };
  P.file = (file) => file.arrayBuffer().then((buf) => P.buffer(buf, file.name));
})();
