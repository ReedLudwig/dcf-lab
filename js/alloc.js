/* DCF Lab - Allocation tab: where the money is, two-year performance vs SPY and each sector's
   fund, correlations, share of risk, Black-Litterman views, and several ways to split the money.
   Order: settings, reading holdings, the maths (DL.alloc, no page access), then the page. */
"use strict";
(() => {
  const DL = window.DL;
  const RF = 0.04;           // return on cash assumed a year
  const DEFAULT_CAP = 0.4;   // most of the stock money in one stock, unless the visitor changes it
  const MIN_DAYS = 40;       // fewer closes than this: too short to measure
  const ROUGH_DAYS = 126;    // under about six months: usable, but say it's rough
  const CONF = [[0.3, "low"], [0.5, "medium"], [0.8, "high"]];
  const confWord = (c) => (c >= 0.7 ? "high" : c >= 0.45 ? "medium" : "low");
  const sum = (a) => a.reduce((s, x) => s + x, 0);

  /* ================================================================ reading holdings */
  const isCash = (t) => /^(CASH|\$|USD)$/i.test((t || "").trim());

  /* Exact ticker, or a company name only one covered company starts with ("Boeing"). Never a
     near match: a missing ticker must not quietly turn into some other company. */
  const findTicker = (s) => {
    const q = (s || "").trim();
    const t = q.toUpperCase().replace(/\./g, "-");
    if (!q) return { t: null, many: [] };
    if (isCash(q)) return { t: "CASH", many: [] };
    if (DL.info(t)) return { t, many: [] };
    if (q.length < 3) return { t: null, many: [] };
    const ql = q.toLowerCase();
    const hits = Object.entries(DL.data.sectors).filter(([, v]) => {
      const n = (v.name || "").toLowerCase().replace(/^the /, "");
      return n.startsWith(ql) && !/[a-z0-9]/.test(n.charAt(ql.length));
    }).map(([k]) => k);
    return hits.length === 1 ? { t: hits[0], many: [] } : { t: null, many: hits.slice(0, 4) };
  };

  /* "UNP 120", "BA $15,000", "DY 40 shares", "Boeing 10", "CASH 5,000", or comma/tab separated. */
  const parseLine = (line) => {
    const raw = line.trim();
    if (!raw || raw.startsWith("#")) return null;
    const s = raw.replace(/(^|[\s$])(\d{1,3}(?:,\d{3})+)(?=\s|$|\.\d)/g, (_, a, n) => a + n.replace(/,/g, "")) // 15,000
      .replace(/[,\t]/g, " ").trim();
    const m = s.match(/^([A-Za-z][A-Za-z0-9.\-/^&' ]*?):?\s+(\$)?\s*(\d+\.?\d*|\.\d+)\s*(\$|usd|dollars|shares|share|sh)?$/i);
    if (!m) return { err: raw };
    const amt = parseFloat(m[3]), f = findTicker(m[1]);
    if (!f.t) return { err: raw, many: f.many };
    if (!(amt > 0) || !DL.isNum(amt)) return { err: raw };
    return { t: f.t, amt, unit: f.t === "CASH" || m[2] || /\$|usd|dollar/i.test(m[4] || "") ? "usd" : "sh" };
  };
  const clean = (list) => (Array.isArray(list) ? list : []) // saved or linked holdings, made safe
    .filter((h) => h && typeof h.t === "string" && DL.isNum(h.amt) && h.amt > 0)
    .map((h) => (isCash(h.t) ? { t: "CASH", amt: h.amt, unit: "usd" } : { t: h.t.toUpperCase(), amt: h.amt, unit: h.unit === "usd" ? "usd" : "sh" }));
  const addTo = (list, h) => {
    const ex = list.find((x) => x.t === h.t && x.unit === h.unit);
    if (ex) ex.amt += h.amt; else list.push({ t: h.t, amt: h.amt, unit: h.unit });
    return list;
  };
  const planString = (list) => list.map((h) => `${h.t}:${h.unit === "usd" ? "$" : ""}${h.amt}`).join(",");
  const readPlan = (s) => { // {list, bad}: bad = parts of the link we couldn't use
    const list = [], bad = [];
    s.split(",").filter(Boolean).forEach((p) => {
      const [t, a] = p.split(":"), amt = parseFloat((a || "").replace("$", ""));
      if (t && amt > 0 && (isCash(t) || DL.info(t.toUpperCase()))) clean([{ t, amt, unit: a.startsWith("$") ? "usd" : "sh" }]).forEach((h) => addTo(list, h));
      else bad.push(p);
    });
    return { list, bad };
  };
  const cleanViews = (list) => (Array.isArray(list) ? list : []).filter((v) => v && typeof v.on === "string" && DL.isNum(v.d) && v.c > 0 && v.c < 1);
  const viewString = (list) => list.map((v) => [v.on, v.d, v.c].join("~")).join(";");
  const readViews = (s) => cleanViews((s || "").split(";").map((p) => { const [on, d, c] = p.split("~"); return { on, d: parseFloat(d), c: parseFloat(c) }; }))
    .filter((v) => DL.info(v.on) || DL.SECTOR_ETF[v.on]);

  /* ================================================================ maths */
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const mul = (C, w) => C.map((row) => dot(row, w));
  const volOf = (C, w) => Math.sqrt(Math.max(dot(w, mul(C, w)), 0));
  const logRet = (c) => { const r = []; for (let i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1])); return r; };
  /* The dates on which every ticker has a close, and those closes. */
  const align = (hists, tickers) => {
    const maps = tickers.map((t) => new Map(hists[t].d.map((d, i) => [d, hists[t].c[i]])));
    const dates = hists[tickers[0]].d.filter((d) => maps.every((m) => m.has(d)));
    return { dates, px: maps.map((m) => dates.map((d) => m.get(d))) };
  };
  /* Yearly covariance of daily returns (sample covariance x 252 trading days). */
  const covMatrix = (rets) => {
    const T = rets[0].length, dev = rets.map((r) => { const m = sum(r) / T; return r.map((x) => x - m); });
    const C = dev.map(() => []);
    dev.forEach((a, i) => { for (let j = 0; j <= i; j++) C[i][j] = C[j][i] = (dot(a, dev[j]) / (T - 1)) * 252; });
    return C;
  };
  const riskShares = (C, w) => {
    const Cw = mul(C, w), v = dot(w, Cw);
    return { vol: Math.sqrt(Math.max(v, 0)), share: w.map((x, i) => (v > 0 ? (x * Cw[i]) / v : 0)) };
  };
  /* Equal risk: minimise 1/2 x'Cx - sum(ln x)/n one stock at a time, then scale to 1.
     Always settles on the one answer, also when some stocks move opposite to others. */
  const riskParity = (C) => {
    const n = C.length, x = C.map((r, i) => 1 / Math.sqrt(Math.max(r[i], 1e-12) * n));
    for (let it = 0; it < 5000; it++) {
      let move = 0;
      for (let i = 0; i < n; i++) {
        const cii = Math.max(C[i][i], 1e-12), rest = dot(C[i], x) - C[i][i] * x[i];
        const nx = (-rest + Math.sqrt(rest * rest + (4 * cii) / n)) / (2 * cii);
        move = Math.max(move, Math.abs(nx - x[i]) / nx); x[i] = nx;
      }
      if (move < 1e-11) break;
    }
    const s = sum(x);
    return x.map((v) => v / s);
  };
  /* Highest mu'w - gamma/2 w'Cw with 0 <= w <= cap and sum(w) = 1. Repeatedly moves money from
     the stock that adds least to the one that adds most, until no such move helps. */
  const meanVar = (mu, C, gamma, cap, start) => {
    const n = mu.length, cp = Math.max(cap, 1 / n);
    const w = start ? start.slice() : new Array(n).fill(1 / n);
    const Cw = mul(C, w), g = mu.map((m, i) => m - gamma * Cw[i]);
    const tol = 1e-11 * Math.max(1, gamma);
    for (let it = 0; it < 50000; it++) {
      let a = -1, b = -1;
      for (let i = 0; i < n; i++) {
        if (w[i] < cp - 1e-14 && (a < 0 || g[i] > g[a])) a = i;
        if (w[i] > 1e-14 && (b < 0 || g[i] < g[b])) b = i;
      }
      if (a < 0 || b < 0 || g[a] - g[b] < tol) break;
      const curve = gamma * (C[a][a] + C[b][b] - 2 * C[a][b]);
      const step = Math.min(cp - w[a], w[b], curve > 0 ? (g[a] - g[b]) / curve : Infinity);
      w[a] += step; w[b] -= step;
      for (let i = 0; i < n; i++) g[i] -= gamma * step * (C[i][a] - C[i][b]);
    }
    return w;
  };
  /* Search along the efficient frontier: the most risk-taking mix for which ok(mix, gamma) holds. */
  const alongFrontier = (mu, C, cap, ok) => {
    let lo = Math.log(1e-4), hi = Math.log(1e5), best = meanVar(mu, C, 1e5, cap);
    const w0 = meanVar(mu, C, 1e-4, cap, best);
    if (ok(w0, 1e-4)) return w0;
    for (let it = 0; it < 50; it++) {
      const mid = (lo + hi) / 2, gamma = Math.exp(mid), w = meanVar(mu, C, gamma, cap, best);
      if (ok(w, gamma)) { hi = mid; best = w; } else lo = mid;
    }
    return best;
  };
  /* Best extra return per unit of swing: on the frontier, the ratio peaks where gamma = return / variance.
     null when no allowed mix is expected to beat cash (the ratio then means nothing). */
  const maxSharpe = (mu, C, cap) => {
    const top = meanVar(mu, C, 1e-9, cap);
    if (!(dot(mu, top) > 1e-12)) return null;
    return alongFrontier(mu, C, cap, (w, gamma) => gamma * dot(w, mul(C, w)) >= dot(mu, w));
  };
  /* Highest expected return without swinging more than maxVol; ok = false if even the calmest allowed mix does. */
  const atRisk = (mu, C, cap, maxVol) => {
    const fits = (w) => volOf(C, w) <= maxVol * (1 + 1e-9);
    const w = alongFrontier(mu, C, cap, fits);
    return { w, ok: fits(w) };
  };
  const solve = (A, b) => { // small linear system (Gaussian elimination)
    const n = A.length, M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
      [M[i], M[p]] = [M[p], M[i]];
      const d = M[i][i] || 1e-12;
      for (let k = 0; k < n; k++) if (k !== i) { const f = M[k][i] / d; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
    }
    return M.map((r, i) => r[n] / (r[i] || 1e-12));
  };
  /* Black-Litterman: start from the returns that make today's mix the best mix, then tilt by the
     views. P = one row of weights per view, Q = extra return over neutral, conf = 0 to 1.
     A single view moves its own group by exactly conf x Q. Returns are over cash. */
  const blackLitterman = (C, w0, P, Q, conf) => {
    const delta = 2.5, tau = 0.05;
    const pi = mul(C, w0).map((x) => delta * x);
    if (!P.length) return { pi, mu: pi };
    const tCP = P.map((p) => mul(C, p).map((x) => tau * x));
    const A = P.map((p, i) => tCP.map((v, j) => dot(p, v) * (i === j ? 1 / conf[i] : 1))); // omega = own variance x (1 - conf) / conf
    const x = solve(A, Q);
    return { pi, mu: pi.map((v, i) => v + sum(tCP.map((col, k) => col[i] * x[k]))) };
  };
  const worstDrop = (vals) => { let pk = -Infinity, dd = 0; vals.forEach((v) => { pk = Math.max(pk, v); dd = Math.min(dd, v / pk - 1); }); return dd; };
  /* Daily returns on `dates`; before the first close the money sits in cash and earns the cash rate. */
  const dailyReturns = (h, dates, cashDay) => {
    const m = new Map(h.d.map((d, i) => [d, h.c[i]]));
    let prev = null;
    return dates.map((d, k) => {
      const c = m.get(d);
      const r = prev == null ? (k ? cashDay : 0) : c != null ? c / prev - 1 : 0;
      if (c != null) prev = c;
      return r;
    });
  };
  const cashDaily = Math.pow(1 + RF, 1 / 252) - 1;
  /* Value of $100, reset to the same weights every day. */
  const backtest = (dates, daily, ws, cashW) => {
    let v = 100;
    return dates.map((d, k) => { if (k) v *= 1 + (1 - cashW) * ws.reduce((s, w, i) => s + w * daily[i][k], 0) + cashW * cashDaily; return [d, v]; });
  };
  /* Limit actually used: the visitor's, or 40%. With two stocks 40% can't add up to 100% and would
     force every mix to 50/50, so the default is no limit there. */
  const capFor = (n, wanted) => Math.max(DL.isNum(wanted) ? wanted : n === 2 ? 1 : DEFAULT_CAP, 1 / n);

  const MIXES = {
    now: ["Your mix now", "What you hold today."],
    sharpe: ["Best return per unit of risk", "The most expected return for each unit of swing (highest Sharpe ratio), using the expected returns above."],
    samerisk: ["Highest return at today's risk", "The most expected return without swinging more than your mix does now."],
    minvar: ["Least risk", "The smallest swings possible with these stocks (minimum variance)."],
    diverse: ["Most diversified", "Leans on stocks that move least with the others (low covariance), so their swings cancel out most."],
    parity: ["Equal risk", "Every stock causes the same share of the swings (risk parity)."],
    equal: ["Equal weight", "The same money in every stock."],
  };
  /* All the mixes: [{k, name, why, w}], plus notes about anything the visitor should know. */
  const buildMixes = (C, mu, w0, cap, tick) => {
    const n = w0.length, out = { now: w0 }, notes = [], pc = (x) => DL.pct(x, 0);
    if (n > 1) {
      const vols = C.map((r, i) => Math.sqrt(r[i]));
      out.minvar = meanVar(new Array(n).fill(0), C, 1, cap);
      const best = maxSharpe(mu, C, cap);
      if (!best) notes.push("With your views, no mix is expected to earn more than cash, so \"Best return per unit of risk\" shows the least-risk mix.");
      out.sharpe = best || out.minvar;
      const same = atRisk(mu, C, cap, volOf(C, w0));
      if (!same.ok) notes.push(`With at most ${pc(cap)} in one stock, no mix swings as little as yours does now. "Highest return at today's risk" shows the calmest one allowed.`);
      out.samerisk = same.w;
      out.diverse = maxSharpe(vols, C, cap); // most diversified = highest average volatility per unit of portfolio volatility
      out.parity = riskParity(C);
      out.equal = new Array(n).fill(1 / n);
      const big = w0.map((w, i) => [w, tick[i]]).filter(([w]) => w > cap + 1e-9);
      if (big.length) notes.push(`${big.map(([w, t]) => `${t} is ${DL.pct(w)} of your stock money`).join(" and ")}, above the ${pc(cap)} limit. The first four mixes have to trim that, so they can show a lower expected return than you have now.`);
      const over = out.parity.map((w, i) => [w, tick[i]]).filter(([w]) => w > cap + 1e-9);
      if (over.length) notes.push(`"Equal risk" ignores the limit: it needs ${over.map(([w, t]) => `${pc(w)} in ${t}`).join(" and ")}.`);
    }
    return { mixes: Object.keys(MIXES).filter((k) => out[k]).map((k) => ({ k, name: MIXES[k][0], why: MIXES[k][1], w: out[k] })), notes };
  };

  DL.alloc = { RF, findTicker, parseLine, readPlan, planString, readViews, viewString, align, logRet, covMatrix, riskShares, riskParity, meanVar, maxSharpe, atRisk, blackLitterman, worstDrop, dailyReturns, backtest, capFor, buildMixes };

  /* ================================================================ page */
  let holdings = [];         // [{t, amt, unit: "sh"|"usd"}]; t = "CASH" for cash
  let views = [];            // [{on: sector or ticker, d: extra return a year, c: confidence 0-1}]
  let pick = "sharpe";       // mix shown in the trade list
  let capWanted = null;      // the visitor's own limit, or null for the default
  let runId = 0;

  // one fixed color per mix, in an order checked for color-blind readers
  const MIX_COLOR = { now: "#257de0", sharpe: "#f47230", samerisk: "#00b894", minvar: "#f2a600", diverse: "#ee7fac", parity: "#008a17", equal: "#6a4ce2" };
  const BENCH = "var(--series-bench)";
  const dollars = (v) => "$" + v.toFixed(0);
  const signedDollars = (v) => (Math.round(v) === 0 ? "$0" : (v > 0 ? "+$" : "-$") + Math.abs(Math.round(v)).toLocaleString("en-US"));
  const points = (x) => { const s = (x * 100).toFixed(1); return `${s === "-0.0" || s === "0.0" ? "0.0" : (x > 0 ? "+" : "") + s} pts`; };
  const table = (head, body) => `<div style="overflow-x:auto"><table class="t">${head}${body}</table></div>`;
  const warn = (txt) => `<div style="margin-top:6px"><span class="pill warn" style="border-radius:8px;padding:3px 10px">${txt}</span></div>`;

  const valueOf = (h) => {
    if (h.unit === "usd") return h.amt;
    const lp = DL.livePrice(h.t);
    return lp ? lp.p * h.amt : null;
  };
  const save = () => {
    DL.store.set("plan", holdings); DL.store.set("views", views); DL.store.set("cap", capWanted);
    // After an edit the link no longer describes the page; drop it so a reload keeps the edit.
    if (DL.hashParams().plan) { history.replaceState(null, "", location.pathname + location.search + "#tab=alloc"); say(""); }
  };
  const say = (html) => { DL.$("#h-msg").innerHTML = html; };

  const renderTable = () => {
    const box = DL.$("#h-table");
    if (!holdings.length) { box.innerHTML = `<div class="empty">No holdings yet. Add a ticker above or paste a list.</div>`; return; }
    box.innerHTML = table(`<tr><th>Stock</th><th>Sector</th><th class="r">Amount</th><th class="r">Price</th><th class="r">Value</th><th></th></tr>`,
      holdings.map((h, i) => {
        const cash = h.t === "CASH", info = DL.info(h.t) || {}, lp = DL.livePrice(h.t), val = valueOf(h), usd = h.unit === "usd";
        const input = `<input type="number" min="0" step="any" value="${h.amt}" data-i="${i}" aria-label="${DL.esc(cash ? "Cash" : h.t)} amount in ${usd ? "dollars" : "shares"}" style="width:90px">`;
        return `<tr><td>${cash ? `<b>Cash</b> <span class="muted small">assumed to earn ${DL.pct(RF, 0)} a year</span>` : `<b>${DL.esc(h.t)}</b> <span class="muted small">${DL.esc(info.name || "not covered any more")}</span> ${DL.priceNote(h.t)}`}</td>
          <td class="small">${cash ? "Cash" : DL.esc(info.sector || "")}</td>
          <td class="r nowrap">${usd ? "$ " : ""}${input}${usd ? "" : " sh"}</td>
          <td class="r num">${cash ? "-" : lp ? DL.price(lp.p) : "n/a"}</td><td class="r num">${DL.isNum(val) ? DL.money(val) : "n/a"}</td>
          <td class="r"><button class="btn small" data-rm="${i}" aria-label="Remove ${DL.esc(cash ? "cash" : h.t)}">Remove</button></td></tr>`;
      }).join(""));
  };

  /* Holdings merged to one row per stock (10 shares plus $5,000 of BA is one position). */
  const positions = () => {
    const m = new Map(), noPrice = [];
    holdings.forEach((h) => {
      const v = valueOf(h);
      if (!DL.isNum(v)) { noPrice.push(h.t); return; }
      const r = m.get(h.t) || { t: h.t, value: 0, info: h.t === "CASH" ? { name: "Cash", sector: "Cash" } : DL.info(h.t) || {} };
      r.value += v; m.set(h.t, r);
    });
    return { rows: [...m.values()], noPrice };
  };

  const analyze = async () => {
    const out = DL.$("#alloc-out"), id = ++runId;
    const { rows, noPrice } = positions();
    if (!rows.length) { out.innerHTML = noPrice.length ? `<div class="card empty" style="margin-top:16px">No price for ${DL.esc(noPrice.join(", "))}.</div>` : ""; return; }
    const total = sum(rows.map((r) => r.value));
    const stockRows = rows.filter((r) => r.t !== "CASH"), cashVal = total - sum(stockRows.map((r) => r.value));

    const bySector = {};
    rows.forEach((r) => { const s = r.info.sector || "Other"; bySector[s] = (bySector[s] || 0) + r.value; });
    out.style.minHeight = out.offsetHeight + "px"; // keeps the scroll position while redrawing
    out.innerHTML = `<div class="grid2" style="margin-top:16px">
      <div class="card"><h3>Where the money is</h3><p class="lede">${DL.money(total)} ${stockRows.length ? `across ${stockRows.length} stock${stockRows.length === 1 ? "" : "s"}${cashVal > 0 ? " plus cash" : ""}` : "in cash"}, at the latest prices.${noPrice.length ? warn(`not counted, no price: ${DL.esc(noPrice.join(", "))}`) : ""}</p><div id="a-w"></div></div>
      <div class="card"><h3>By sector</h3><p class="lede">Each company's S&amp;P-style sector.</p><div id="a-s"></div></div></div>
      <div id="a-hist"><div class="card" style="margin-top:16px"><div class="empty">Loading two years of daily prices&hellip;</div></div></div>`;
    DL.chart.hbars(DL.$("#a-w"), { rows: rows.slice().sort((a, b) => b.value - a.value).map((r) => ({ label: r.t === "CASH" ? "Cash" : r.t, value: r.value / total, text: `${DL.pct(r.value / total)} · ${DL.money(r.value)}`, tip: `${r.t === "CASH" ? "Cash" : `${r.t} ${r.info.name || ""}`}: ${DL.money(r.value)} (${DL.pct(r.value / total)} of the total)` })) });
    DL.chart.hbars(DL.$("#a-s"), { rows: Object.entries(bySector).sort((a, b) => b[1] - a[1]).map(([s, v]) => ({ label: s, value: v / total, text: DL.pct(v / total), tip: `${s}: ${DL.money(v)}` })) });

    const box = DL.$("#a-hist");
    const message = (txt) => { box.innerHTML = `<div class="card" style="margin-top:16px"><div class="empty">${txt}</div></div>`; out.style.minHeight = ""; };
    if (!stockRows.length) { message("Add a stock to see performance and risk."); return; }

    const etfs = [...new Set(stockRows.map((r) => DL.SECTOR_ETF[r.info.sector]).filter(Boolean))];
    const hists = {};
    await Promise.all([...new Set([...stockRows.map((r) => r.t), "SPY", ...etfs])].map(async (t) => (hists[t] = await DL.history(t))));
    if (id !== runId) return; // a newer edit is already drawing
    const days = (t) => (hists[t] && hists[t].d ? hists[t].d.length : 0);
    const used = stockRows.filter((r) => days(r.t) >= MIN_DAYS), left = stockRows.filter((r) => days(r.t) < MIN_DAYS);
    const leftNote = left.length ? `left out of everything below: ${DL.esc(left.map((r) => (days(r.t) ? `${r.t} (only ${days(r.t)} trading days of prices, needs ${MIN_DAYS})` : `${r.t} (no price history)`)).join(", "))}` : "";
    if (!used.length || !days("SPY")) { message(leftNote ? leftNote.replace(/^l/, "L").replace(" of everything below", "") : "No price history could be loaded. Try again in a minute."); return; }

    /* ---- numbers ---- */
    const tick = used.map((r) => r.t), n = tick.length;
    const stockVal = sum(used.map((r) => r.value)), grand = stockVal + cashVal, cashW = cashVal / grand;
    const w0 = used.map((r) => r.value / stockVal); // weights within the stocks
    const dates = hists.SPY.d, lastK = dates.length - 1;
    const daily = tick.map((t) => dailyReturns(hists[t], dates, cashDaily));
    const added = tick.filter((t) => hists[t].d[0] > dates[0]).map((t) => `${t} (${DL.niceDate(hists[t].d[0])})`);
    const spy = dates.map((d, k) => [d, (hists.SPY.c[k] / hists.SPY.c[0]) * 100]);
    const result = (pts) => ({ pts, tot: pts[lastK][1] / 100 - 1, dd: worstDrop(pts.map((p) => p[1])) });
    const mine = result(backtest(dates, daily, w0, cashW)), bench = result(spy);

    const al = align(hists, tick); // risk uses only days every stock traded
    if (al.dates.length < MIN_DAYS) { message(`${DL.esc(tick.join(", "))} have only ${al.dates.length} trading days in common, too few to compare. Remove the one that listed last or stopped trading.`); return; }
    const C = covMatrix(al.px.map(logRet));
    const vols = C.map((row, i) => Math.sqrt(row[i]));
    const corr = C.map((row, i) => row.map((x, j) => x / (vols[i] * vols[j] || 1)));
    const rs = riskShares(C, w0), spyVol = Math.sqrt(covMatrix([logRet(hists.SPY.c)])[0][0]);
    const winNote = al.dates[0] > dates[0] ? ` Measured from ${DL.niceDate(al.dates[0])}, the first day every stock traded.` : "";
    const rough = al.dates.length < ROUGH_DAYS ? warn(`only ${al.dates.length} days in common, so treat correlations, risk and the mixes as rough`) : "";

    const members = (v) => tick.map((t, i) => t === v.on || used[i].info.sector === v.on);
    const live = views.filter((v) => members(v).some(Boolean));
    const bl = blackLitterman(C, w0, live.map((v) => { const m = members(v), k = m.filter(Boolean).length; return m.map((x) => (x ? 1 / k : 0)); }), live.map((v) => v.d), live.map((v) => v.c));
    const cap = capFor(n, capWanted), { mixes, notes } = buildMixes(C, bl.mu, w0, cap, tick);
    mixes.forEach((m) => {
      m.vol = (1 - cashW) * volOf(C, m.w); m.ret = RF + (1 - cashW) * dot(m.w, bl.mu);
      m.ratio = m.vol > 0 ? (m.ret - RF) / m.vol : 0;
      Object.assign(m, result(backtest(dates, daily, m.w, cashW)));
    });

    /* ---- performance, sectors, correlation, risk ---- */
    let h = `<div class="card" style="margin-top:16px"><h3>How this mix did over two years</h3>
      <p class="lede">Today's mix${cashW > 0 ? ` (incl. ${DL.pct(cashW, 0)} cash at ${DL.pct(RF, 0)} a year)` : ""}, kept at these weights since ${DL.niceDate(dates[0])}, using ${DL.term("adjclose", "adjusted closes")} (dividends included). $100 became <b>${dollars(mine.pts[lastK][1])}</b> (${DL.pctSigned(mine.tot)}; worst drop from a high ${DL.pct(mine.dd, 0)}), against <b>${dollars(spy[lastK][1])}</b> (${DL.pctSigned(bench.tot)}; worst drop ${DL.pct(bench.dd, 0)}) in SPY.
      ${added.length ? warn(`listed during these two years, held as cash until then: ${DL.esc(added.join(", "))}`) : ""}${leftNote ? warn(leftNote) : ""}</p><div id="a-perf"></div></div>`;
    const secs = [...new Set(used.map((r) => r.info.sector))].filter((s) => DL.SECTOR_ETF[s] && days(DL.SECTOR_ETF[s]));
    if (secs.length) h += `<div class="card"><h3>Your stocks in each sector vs that sector's fund</h3><p class="lede">Your holdings in a sector, weighted as you hold them, against the matching sector ETF over the same days.</p><div class="${secs.length > 1 ? "grid2" : ""}" id="a-sec"></div></div>`;
    h += `<div class="grid2" style="margin-top:16px"><div class="card" style="min-width:0"><h3>Which stocks move together</h3><p class="lede">Daily ${DL.term("corr", "correlation")}.${winNote} Dark blue = move together; red = move opposite; gray = unrelated.${rough}</p><div id="a-corr" style="overflow:auto"></div></div>
      <div class="card" style="min-width:0"><h3>Each stock's ${DL.term("riskshare", "share of the risk")}</h3><p class="lede">The stocks swing about <b>${DL.pct(rs.vol, 0)}</b> a year${cashW > 0 ? `; with your cash, the whole portfolio about <b>${DL.pct(rs.vol * (1 - cashW), 0)}</b>` : ""} (${DL.term("vol", "volatility")}; SPY: ${DL.pct(spyVol, 0)}). Gray = share of the stock money, blue = share of the swings.</p><div id="a-risk"></div></div></div>`;

    /* ---- views and mixes ---- */
    if (n > 1) {
      const sectors = [...new Set(used.map((r) => r.info.sector).filter(Boolean))];
      const all = live.find((v) => members(v).every(Boolean));
      h += `<div class="card" style="margin-top:16px"><h3>Your views (${DL.term("bl", "Black-Litterman")})</h3>
        <p class="lede">Neutral returns are the ones that would make today's mix the best mix. Add what you believe, e.g. "Industrials +10% a year, medium confidence", to tilt them and the mixes below.
        Confidence sets how much of your number counts: low ${DL.pct(CONF[0][0], 0)}, medium ${DL.pct(CONF[1][0], 0)}, high ${DL.pct(CONF[2][0], 0)}. Stocks that move with the ones you name shift too.</p>
        <div class="inline" style="margin:6px 0">
          <select id="v-on" aria-label="Stock or sector">${sectors.map((x) => `<option value="${DL.esc(x)}">${DL.esc(x)} (sector)</option>`).join("")}${tick.map((t) => `<option value="${DL.esc(t)}">${DL.esc(t)}</option>`).join("")}</select>
          <input type="number" id="v-d" placeholder="+10" step="any" aria-label="Extra return a year in percent" style="width:80px"> % a year more (or less) than neutral
          <select id="v-c" aria-label="Confidence">${CONF.map(([c, w]) => `<option value="${c}"${c === 0.5 ? " selected" : ""}>${w} confidence</option>`).join("")}</select>
          <button class="btn primary" id="v-add">Add view</button>
        </div>
        ${views.length ? `<div class="small">${views.map((v, i) => `<span class="pill">${DL.esc(v.on)} ${DL.pctSigned(v.d, +(v.d * 100).toFixed(1) % 1 ? 1 : 0)} · ${confWord(v.c)}${live.includes(v) ? "" : " · not used, you hold none"} <button class="btn small" data-vrm="${i}" aria-label="Remove this view">x</button></span>`).join(" ")}</div>` : `<div class="small muted">No views yet, so "Best return per unit of risk" stays at or near what you hold. Add a view to move it.</div>`}
        ${all ? `<div class="small muted" style="margin-top:6px">${DL.esc(all.on)} covers every stock you hold, so that view lifts or lowers them all and mostly moves the mixes toward (or away from) equal weights. To favor one stock over another, pick a stock.</div>` : ""}
        <div style="margin-top:8px">${table(`<tr><th>Stock</th><th class="r">Neutral expected return</th><th class="r">With your views</th><th class="r">Volatility</th><th class="r">Worst drop, 2 years</th></tr>`,
          tick.map((t, i) => `<tr><td><b>${DL.esc(t)}</b> <span class="small muted">${DL.esc(used[i].info.sector || "")}</span></td><td class="r num">${DL.pct(RF + bl.pi[i])}</td><td class="r num"><b>${DL.pct(RF + bl.mu[i])}</b></td><td class="r num">${DL.pct(vols[i], 0)}</td><td class="r num">${DL.pct(worstDrop(hists[t].c), 0)}</td></tr>`).join(""))}</div>
        <p class="small muted" style="margin-top:8px">Expected returns = ${DL.pct(RF, 0)} cash rate + extra return for the risk. They are model numbers for comparing mixes, not forecasts.</p></div>`;
      h += `<div class="card"><h3>Different ways to split the money</h3>
        <p class="lede">Each mix uses the same stocks${cashW > 0 ? ` and keeps your ${DL.pct(cashW, 0)} cash` : ""}. "Last 2 years" = how that mix would have done, kept at those weights. The mixes are built from those same two years, so that column flatters them: treat it as a check, not a promise.</p>
        <div class="inline small" style="margin-bottom:8px"><label for="v-cap">Most of the stock money in one stock</label> <input type="number" id="v-cap" value="${Math.round(cap * 100)}" min="${Math.ceil(100 / n)}" max="100" step="5" style="width:70px">%</div>
        ${table(`<tr><th>Mix</th><th class="r">Expected return / yr</th><th class="r">Expected swings / yr</th><th class="r">Return per risk</th><th class="r">Last 2 years</th><th class="r">vs your mix</th><th class="r">Worst drop</th></tr>`,
          mixes.map((m) => `<tr data-mix="${m.k}"><td style="min-width:200px"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:7px;background:${MIX_COLOR[m.k]}"></span><b>${m.name}</b><div class="small muted">${DL.esc(m.why)}</div></td><td class="r num">${DL.pct(m.ret)}</td><td class="r num">${DL.pct(m.vol)}</td><td class="r num">${m.ratio.toFixed(2)}</td><td class="r num">${DL.pctSigned(m.tot)}</td><td class="r num">${m.k === "now" ? "" : points(m.tot - mixes[0].tot)}</td><td class="r num">${DL.pct(m.dd, 0)}</td></tr>`).join(""))}
        ${notes.map((x) => `<div class="small muted" style="margin-top:6px">${DL.esc(x)}</div>`).join("")}
        <div class="inline" style="margin-top:16px"><label for="v-pick"><b>Trades to get to</b></label> <select id="v-pick">${mixes.slice(1).map((m) => `<option value="${m.k}">${m.name}</option>`).join("")}</select></div>
        <div id="a-trades" style="margin-top:6px"></div>
        <div class="small muted" style="margin-top:14px">$100 two years ago in each mix. The bold lines are your mix and the one picked above.</div>
        <div id="a-mix"></div></div>`;
    }
    box.innerHTML = h;

    /* ---- charts ---- */
    DL.chart.line(DL.$("#a-perf"), { series: [{ name: "Your mix", color: "var(--series-1)", points: mine.pts }, { name: "SPY (whole market)", color: BENCH, points: spy }], baseline: 100, yFormat: dollars, label: "Your mix vs SPY, $100 start" });
    secs.forEach((s) => {
      const etf = DL.SECTOR_ETF[s], idx = tick.map((_, i) => i).filter((i) => used[i].info.sector === s);
      const part = sum(idx.map((i) => w0[i]));
      const own = result(backtest(dates, idx.map((i) => daily[i]), idx.map((i) => w0[i] / part), 0));
      const fund = result(backtest(dates, [dailyReturns(hists[etf], dates, 0)], [1], 0));
      const div = document.createElement("div");
      div.style.minWidth = "0";
      div.innerHTML = `<div class="small"><b>${DL.esc(s)}</b>: your ${DL.esc(idx.map((i) => tick[i]).join(", "))} ${DL.pctSigned(own.tot, 0)} vs ${etf} ${DL.pctSigned(fund.tot, 0)}</div><div></div>`;
      DL.$("#a-sec").appendChild(div);
      DL.chart.line(div.lastElementChild, { series: [{ name: `Your ${s} stocks`, color: "var(--series-1)", points: own.pts }, { name: etf, color: BENCH, points: fund.pts }], baseline: 100, height: 230, yFormat: dollars, label: `Your ${s} stocks vs ${etf}, $100 start` });
    });
    DL.$("#a-corr").innerHTML = n < 2 ? `<div class="empty">Add a second stock to see correlations and other ways to split the money.</div>` :
      `<table class="heat"><tr><th></th>${tick.map((t) => `<th>${DL.esc(t)}</th>`).join("")}</tr>${tick.map((a, i) => `<tr><th class="row">${DL.esc(a)}</th>${tick.map((b, j) => {
        if (i === j) return `<td style="background:var(--rule-2)"></td>`;
        const v = corr[i][j];
        const word = v > 0.7 ? "move closely together" : v > 0.4 ? "often move together" : v > 0.15 ? "loosely related" : v > -0.15 ? "mostly unrelated" : "tend to move opposite";
        return `<td style="background:${DL.chart.divColor(v)};color:${Math.abs(v) > 0.55 ? "#fff" : "var(--ink)"}" data-tip="${DL.esc(`${a} & ${b}: correlation ${v.toFixed(2)}, ${word}. Covariance ${C[i][j].toFixed(3)} a year.`)}">${v.toFixed(2)}</td>`;
      }).join("")}</tr>`).join("")}</table>`;
    const bar = (x, color) => `<div class="hb-track thin"><div class="hb-bar" style="left:0;width:${Math.max(0.5, Math.min(1, x) * 100)}%;background:${color}"></div></div>`;
    DL.$("#a-risk").innerHTML = `<div class="legend"><span><i class="box" style="background:${BENCH}"></i>share of the money</span><span><i class="box" style="background:var(--series-1)"></i>share of the swings</span></div>` +
      tick.map((t, i) => `<div class="pair" data-tip="${DL.esc(`${t}: ${DL.pct(w0[i])} of the money, ${DL.pct(rs.share[i])} of the swings${rs.share[i] < 0 ? " (it cushions the others)" : ""}`)}"><div class="hb-l"><b>${DL.esc(t)}</b></div><div>${bar(w0[i], BENCH)}${bar(rs.share[i], "var(--series-1)")}</div><div class="hb-v num">${DL.pct(rs.share[i], 0)}</div></div>`).join("");
    out.style.minHeight = "";
    if (n < 2) return;

    /* ---- the picked mix: highlighted row, trades, bold line ---- */
    const showPick = () => {
      const sel = mixes.find((m) => m.k === pick) || mixes[1];
      DL.$("#v-pick").value = sel.k;
      DL.$$("[data-mix]", box).forEach((tr) => (tr.style.background = tr.dataset.mix === sel.k ? "var(--accent-soft)" : ""));
      DL.$("#a-trades").innerHTML = table(`<tr><th>Stock</th><th class="r">Now</th><th class="r">Target</th><th class="r">Change ($)</th><th class="r">Change (shares)</th></tr>`,
        tick.map((t, i) => {
          const dv = (sel.w[i] - w0[i]) * stockVal, lp = DL.livePrice(t), sh = lp ? Math.abs(dv / lp.p) : null, none = Math.abs(dv) < 0.5;
          return `<tr><td><b>${DL.esc(t)}</b></td><td class="r num">${DL.pct(w0[i] * (1 - cashW))}</td><td class="r num"><b>${DL.pct(sel.w[i] * (1 - cashW))}</b></td><td class="r num">${signedDollars(dv)}</td><td class="r num">${none ? "no change" : sh == null ? "n/a" : `${dv > 0 ? "buy" : "sell"} ${sh < 10 ? sh.toFixed(1) : Math.round(sh).toLocaleString("en-US")}`}</td></tr>`;
        }).join("") + (cashW > 0 ? `<tr><td><b>Cash</b></td><td class="r num">${DL.pct(cashW)}</td><td class="r num">${DL.pct(cashW)}</td><td class="r num">$0</td><td class="r num">no change</td></tr>` : ""));
      DL.chart.line(DL.$("#a-mix"), { series: mixes.map((m) => ({ name: m.name, color: MIX_COLOR[m.k], points: m.pts })), baseline: 100, yFormat: dollars, label: "Each mix, $100 two years ago" });
      const bold = (k) => k === "now" || k === sel.k, svg = DL.$("#a-mix svg");
      DL.$$("path", svg).forEach((p, i) => { if (!bold(mixes[mixes.length - 1 - i].k)) p.style.opacity = 0.35; }); // charts.js draws the last series first
      DL.$$("circle", svg).forEach((c, i) => { if (!bold(mixes[i].k)) c.style.display = "none"; });
    };
    showPick();
    DL.$("#v-pick").addEventListener("change", (e) => { pick = e.target.value; showPick(); });

    const redo = async (focus) => { save(); await analyze(); const el = DL.$(focus); if (el) el.focus({ preventScroll: true }); };
    const addView = () => {
      const d = parseFloat(DL.$("#v-d").value), on = DL.$("#v-on").value;
      if (!DL.isNum(d) || Math.abs(d) > 200) { DL.$("#v-d").focus(); return; }
      views = views.filter((v) => v.on !== on).concat({ on, d: d / 100, c: parseFloat(DL.$("#v-c").value) }); // one view per stock or sector
      redo("#v-d");
    };
    DL.$("#v-add").addEventListener("click", addView);
    DL.$("#v-d").addEventListener("keydown", (e) => { if (e.key === "Enter") addView(); });
    DL.$("#v-cap").addEventListener("change", (e) => { const v = parseFloat(e.target.value); capWanted = v > 0 ? Math.min(1, v / 100) : null; redo("#v-cap"); });
    DL.$$("[data-vrm]", box).forEach((b) => b.addEventListener("click", () => { views.splice(+b.dataset.vrm, 1); redo("#v-on"); }));
  };

  const refresh = () => { renderTable(); save(); analyze(); };

  DL.ready.then(() => {
    const hp = DL.hashParams(), saved = clean(DL.store.get("plan", []));
    if (hp.plan) { // a shared link: its holdings, views and limit, not the ones saved here
      const p = readPlan(hp.plan), c = parseFloat(hp.cap);
      holdings = p.list; views = readViews(hp.views); capWanted = c > 0 && c <= 1 ? c : null;
      const msg = [];
      if (p.bad.length) msg.push(`Couldn't use from the link: ${DL.esc(p.bad.slice(0, 5).join(", "))}.`);
      if (saved.length && planString(saved) !== planString(holdings)) msg.push(`This is a shared plan. Changing it replaces the one saved on this device. <button class="link" id="plan-mine">Show my saved plan</button>`);
      say(msg.join("<br>"));
      if (DL.$("#plan-mine")) DL.$("#plan-mine").addEventListener("click", () => { location.hash = "tab=alloc"; }); // common.js reloads
    } else {
      holdings = saved; views = cleanViews(DL.store.get("views", []));
      const c = DL.store.get("cap", null); capWanted = DL.isNum(c) && c > 0 && c <= 1 ? c : null;
    }
    renderTable();
    let analyzed = false;
    DL.tabHooks.alloc = () => { if (!analyzed) { analyzed = true; analyze(); } };
    if (!DL.$("#tab-alloc").hidden) DL.tabHooks.alloc();

    const tIn = DL.$("#h-ticker"), aIn = DL.$("#h-amt"), unit = DL.$("#h-unit");
    DL.autocomplete(tIn, () => aIn.focus());
    const add = () => {
      const f = findTicker(tIn.value), amt = parseFloat(aIn.value);
      tIn.style.borderColor = "";
      if (!f.t) {
        tIn.focus(); tIn.style.borderColor = "var(--bad)";
        if (tIn.value.trim()) say(f.many.length ? `Which one: ${DL.esc(f.many.join(", "))}?` : `We don't cover "${DL.esc(tIn.value.trim())}". Pick from the suggestions as you type.`);
        return;
      }
      if (!(amt > 0)) { aIn.focus(); return; }
      addTo(holdings, { t: f.t, amt, unit: f.t === "CASH" ? "usd" : unit.value });
      tIn.value = ""; aIn.value = ""; say("");
      refresh(); tIn.focus();
    };
    DL.$("#h-add").addEventListener("click", add);
    aIn.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    DL.$("#h-paste-go").addEventListener("click", () => {
      const bad = [], why = [];
      let n = 0;
      DL.$("#h-paste").value.split(/\n/).forEach((l) => {
        const r = parseLine(l);
        if (!r) return;
        if (r.err) { bad.push(r.err); why.push(r.many && r.many.length ? `${r.err} (which one: ${r.many.join(", ")}?)` : r.err); }
        else { addTo(holdings, r); n++; }
      });
      DL.$("#h-paste-msg").textContent = `Added ${n}.` + (bad.length ? ` Couldn't read, or not covered: ${why.slice(0, 5).join("; ")}${bad.length > 5 ? ` and ${bad.length - 5} more` : ""}.` : "");
      DL.$("#h-paste").value = bad.join("\n");
      if (n) refresh();
    });
    DL.$("#h-table").addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { holdings.splice(+b.dataset.rm, 1); refresh(); } });
    DL.$("#h-table").addEventListener("change", (e) => {
      const i = e.target.dataset.i, v = parseFloat(e.target.value);
      if (i == null) return;
      if (v > 0) { holdings[+i].amt = v; refresh(); } else renderTable(); // blank or 0: put the old amount back
    });
    DL.$("#plan-link").addEventListener("click", (e) => {
      if (!holdings.length) return;
      const p = { plan: planString(holdings) };
      if (views.length) p.views = viewString(views);
      if (capWanted != null) p.cap = capWanted;
      DL.copyLink(p, e.target);
    });
    DL.$("#plan-clear").addEventListener("click", () => { if (holdings.length && confirm("Clear all holdings?")) { holdings = []; refresh(); } });
  });
})();
