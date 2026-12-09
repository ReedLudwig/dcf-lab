/* DCF Lab - Allocation tab: where the money is, two-year performance vs SPY and each
   sector's fund, correlations, share of risk, and an equal-risk (risk-parity) split. */
"use strict";
(() => {
  const DL = window.DL;
  let holdings = []; // [{t, amt, unit: "sh"|"usd"}]; t = "CASH" for cash
  let views = [];    // Black-Litterman views: [{on, d (extra return a year), c (confidence 0-1)}]
  let pick = "sharpe";
  let cap = 0.4;
  const RF = 0.04;   // cash / T-bill return assumed a year
  const isCash = (t) => /^(CASH|\$|USD)$/i.test(t || "");

  const save = () => DL.store.set("plan", holdings);
  const parseLine = (line) => {
    const s = line.replace(/,/g, " ").replace(/\t/g, " ").trim();
    if (!s || s.startsWith("#")) return null;
    const m = s.match(/^([A-Za-z][A-Za-z0-9.\-\/^]{0,9})\s+(\$)?\s*([\d.]+)\s*(\$|usd|dollars|shares|sh)?$/i);
    if (!m) return { err: line };
    const t = isCash(m[1]) ? "CASH" : DL.resolveTicker(m[1]);
    if (!t) return { err: line, why: "unknown ticker" };
    const amt = parseFloat(m[3]);
    if (!(amt > 0)) return { err: line };
    const unit = m[2] || /\$|usd|dollar/i.test(m[4] || "") ? "usd" : "sh";
    return { t, amt, unit };
  };
  const addHolding = (h) => {
    const ex = holdings.find((x) => x.t === h.t && x.unit === h.unit);
    if (ex) ex.amt += h.amt; else holdings.push({ t: h.t, amt: h.amt, unit: h.unit });
  };
  const planString = () => holdings.map((h) => `${h.t}:${h.unit === "usd" ? "$" : ""}${h.amt}`).join(",");
  const fromPlanString = (s) => s.split(",").map((p) => {
    const [t, a] = p.split(":");
    if (!t || !a) return null;
    const usd = a.startsWith("$");
    const amt = parseFloat(a.replace("$", ""));
    return amt > 0 && (isCash(t) || DL.info(t.toUpperCase())) ? { t: t.toUpperCase(), amt, unit: usd || isCash(t) ? "usd" : "sh" } : null;
  }).filter(Boolean);

  const renderTable = () => {
    const box = DL.$("#h-table");
    if (!holdings.length) { box.innerHTML = `<div class="empty">No holdings yet. Add a ticker above or paste a list.</div>`; return; }
    box.innerHTML = `<table class="t"><tr><th>Stock</th><th>Sector</th><th class="r">Amount</th><th class="r">Price</th><th class="r">Value</th><th></th></tr>` +
      holdings.map((h, i) => {
        if (h.t === "CASH") return `<tr><td><b>Cash</b> <span class="muted small">assumed to earn ${DL.pct(RF, 0)} a year</span></td><td class="small">Cash</td>
          <td class="r">$<input type="number" min="0" step="any" value="${h.amt}" data-i="${i}" style="width:90px"></td><td class="r num">-</td><td class="r num">${DL.money(h.amt)}</td>
          <td class="r"><button class="btn small" data-rm="${i}">Remove</button></td></tr>`;
        const info = DL.info(h.t) || {}, lp = DL.livePrice(h.t);
        const val = valueOf(h);
        return `<tr><td><b>${DL.esc(h.t)}</b> <span class="muted small">${DL.esc(info.name || "")}</span> ${DL.priceNote(h.t)}</td><td class="small">${DL.esc(info.sector || "")}</td>
          <td class="r"><input type="number" min="0" step="any" value="${h.amt}" data-i="${i}" style="width:90px"> ${h.unit === "usd" ? "$" : "sh"}</td>
          <td class="r num">${lp ? DL.price(lp.p) : "n/a"}</td><td class="r num">${DL.isNum(val) ? DL.money(val) : "n/a"}</td>
          <td class="r"><button class="btn small" data-rm="${i}">Remove</button></td></tr>`;
      }).join("") + `</table>`;
  };
  const valueOf = (h) => {
    if (h.unit === "usd" || h.t === "CASH") return h.amt;
    const lp = DL.livePrice(h.t);
    return lp ? lp.p * h.amt : null;
  };

  /* ---------------- math ---------------- */
  const logRet = (c) => { const r = []; for (let i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1])); return r; };
  const align = (hists, tickers) => {
    // common dates where every ticker has a close
    let common = null;
    tickers.forEach((t) => { const s = new Set(hists[t].d); common = common ? common.filter((d) => s.has(d)) : hists[t].d.slice(); });
    const idx = {};
    tickers.forEach((t) => { const m = new Map(hists[t].d.map((d, i) => [d, hists[t].c[i]])); idx[t] = common.map((d) => m.get(d)); });
    return { dates: common || [], px: idx };
  };
  const covMatrix = (rets) => {
    const n = rets.length, T = rets[0].length;
    const mu = rets.map((r) => r.reduce((s, x) => s + x, 0) / T);
    const C = [];
    for (let i = 0; i < n; i++) { C.push([]); for (let j = 0; j < n; j++) {
      let s = 0;
      for (let k = 0; k < T; k++) s += (rets[i][k] - mu[i]) * (rets[j][k] - mu[j]);
      C[i].push((s / (T - 1)) * 252);
    } }
    return C;
  };
  const mul = (C, w) => C.map((row) => row.reduce((s, x, j) => s + x * w[j], 0));
  const riskShares = (C, w) => {
    const Cw = mul(C, w), v = w.reduce((s, x, i) => s + x * Cw[i], 0);
    return { vol: Math.sqrt(Math.max(v, 0)), share: w.map((x, i) => (v > 0 ? (x * Cw[i]) / v : 0)) };
  };
  const riskParity = (C) => {
    const n = C.length;
    let w = C.map((row, i) => 1 / Math.sqrt(Math.max(row[i], 1e-12)));
    let s = w.reduce((a, b) => a + b, 0); w = w.map((x) => x / s);
    for (let it = 0; it < 2000; it++) {
      const { share } = riskShares(C, w);
      let maxDev = 0;
      w = w.map((x, i) => { maxDev = Math.max(maxDev, Math.abs(share[i] - 1 / n)); return x * Math.pow(1 / n / Math.max(share[i], 1e-9), 0.5); });
      s = w.reduce((a, b) => a + b, 0); w = w.map((x) => x / s);
      if (maxDev < 1e-7) break;
    }
    return w;
  };
  // weights between 0 and cap that add up to 1, as close as possible to v
  const proj = (v, cp) => {
    const n = v.length; cp = Math.max(cp, 1 / n + 1e-9);
    let lo = Math.min(...v) - cp - 1, hi = Math.max(...v) + 1;
    for (let it = 0; it < 100; it++) {
      const mid = (lo + hi) / 2, s = v.reduce((a, x) => a + Math.min(Math.max(x - mid, 0), cp), 0);
      if (s > 1) lo = mid; else hi = mid;
    }
    return v.map((x) => Math.min(Math.max(x - hi, 0), cp));
  };
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  // maximise expected return - gamma/2 x variance, long only, at most `cp` in one stock
  const meanVar = (mu, C, gamma, cp) => {
    const n = mu.length, L = Math.max(...C.map((r) => r.reduce((s, x) => s + Math.abs(x), 0)));
    const eta = Math.min(1, 0.5 / (gamma * L + 1e-12));
    let w = proj(new Array(n).fill(1 / n), cp);
    for (let it = 0; it < 3000; it++) {
      const Cw = mul(C, w);
      const nw = proj(w.map((x, i) => x + eta * (mu[i] - gamma * Cw[i])), cp);
      const d = nw.reduce((s, x, i) => s + Math.abs(x - w[i]), 0);
      w = nw;
      if (d < 1e-10) break;
    }
    return w;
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
  // Black-Litterman: start from the returns that make your current mix the best mix, then tilt by your views
  const blackLitterman = (C, w0, Pm, Q0, conf) => {
    const delta = 2.5, tau = 0.05, n = C.length;
    const pi = mul(C, w0).map((x) => delta * x);
    if (!Pm.length) return { pi, mu: pi };
    const tC = C.map((r) => r.map((x) => tau * x));
    const tCPt = Pm.map((p) => mul(tC, p));                       // k vectors of length n
    const PtCPt = Pm.map((p) => tCPt.map((v) => dot(p, v)));       // k x k
    const omega = PtCPt.map((r, i) => r[i] * (1 - conf[i]) / Math.max(conf[i], 1e-6));
    const A = PtCPt.map((r, i) => r.map((x, j) => x + (i === j ? omega[i] : 0)));
    const gap = Q0;                                               // view = prior + your extra return
    const x = solve(A, gap);
    const mu = pi.map((v, i) => v + tCPt.reduce((s, col, k) => s + col[i] * x[k], 0));
    return { pi, mu };
  };
  const maxDD = (pts) => { let pk = -Infinity, dd = 0; pts.forEach(([, v]) => { pk = Math.max(pk, v); dd = Math.min(dd, v / pk - 1); }); return dd; };
  const indexSeries = (dates, px, tickers, shares) => {
    const vals = dates.map((_, k) => tickers.reduce((s, t, i) => s + shares[i] * px[t][k], 0));
    const v0 = vals[0];
    return dates.map((d, k) => [d, (vals[k] / v0) * 100]);
  };

  /* ---------------- analysis ---------------- */
  let runId = 0;
  const analyze = async () => {
    const out = DL.$("#alloc-out");
    const id = ++runId;
    const rows = holdings.map((h) => ({ ...h, value: valueOf(h), info: h.t === "CASH" ? { name: "Cash", sector: "Cash" } : DL.info(h.t) || {} })).filter((r) => DL.isNum(r.value) && r.value > 0);
    if (!rows.length) { out.innerHTML = ""; return; }
    const total = rows.reduce((s, r) => s + r.value, 0);
    rows.forEach((r) => (r.w = r.value / total));

    // where the money is
    const bySector = {};
    rows.forEach((r) => { const s = r.info.sector || "Other"; bySector[s] = (bySector[s] || 0) + r.value; });
    let html = `<div class="grid2" style="margin-top:16px">
      <div class="card"><h3>Where the money is</h3><p class="lede">${DL.money(total)} across ${rows.filter((r) => r.t !== "CASH").length} stock${rows.filter((r) => r.t !== "CASH").length === 1 ? "" : "s"}${rows.some((r) => r.t === "CASH") ? " plus cash" : ""}, at live prices.</p><div id="a-w"></div></div>
      <div class="card"><h3>By sector</h3><p class="lede">Each stock's sector, as the S&amp;P classifies it.</p><div id="a-s"></div></div></div>`;
    html += `<div id="a-hist"><div class="card" style="margin-top:16px"><div class="empty">Loading two years of daily prices&hellip;</div></div></div>`;
    out.innerHTML = html;
    DL.chart.hbars(DL.$("#a-w"), { rows: rows.slice().sort((a, b) => b.value - a.value).map((r) => ({ label: r.t, value: r.w, text: `${DL.pct(r.w)} · ${DL.money(r.value)}`, tip: `${r.t} ${r.info.name || ""}: ${DL.money(r.value)} (${DL.pct(r.w)} of the total)` })) });
    DL.chart.hbars(DL.$("#a-s"), { rows: Object.entries(bySector).sort((a, b) => b[1] - a[1]).map(([s, v]) => ({ label: s, value: v / total, text: DL.pct(v / total), tip: `${s}: ${DL.money(v)}` })) });

    // histories
    const cashVal = rows.filter((r) => r.t === "CASH").reduce((s, r) => s + r.value, 0);
    const stockRows = rows.filter((r) => r.t !== "CASH");
    const etfs = [...new Set(stockRows.map((r) => DL.SECTOR_ETF[r.info.sector]).filter(Boolean))];
    const need = [...new Set([...stockRows.map((r) => r.t), "SPY", ...etfs])];
    const hists = {};
    await Promise.all(need.map(async (t) => (hists[t] = await DL.history(t))));
    if (id !== runId) return;
    const missing = stockRows.filter((r) => !hists[r.t] || !hists[r.t].d || hists[r.t].d.length < 40).map((r) => r.t);
    const used = stockRows.filter((r) => !missing.includes(r.t));
    const box = DL.$("#a-hist");
    if (used.length < 1 || !hists.SPY) { box.innerHTML = `<div class="card" style="margin-top:16px"><div class="empty">No price history yet for these stocks${missing.length ? " (" + missing.join(", ") + ")" : ""}. The update job fills it in over its next runs.</div></div>`; return; }
    const tick = used.map((r) => r.t);
    const stockVal = used.reduce((s, x) => s + x.value, 0);
    const cashW = cashVal / (stockVal + cashVal);
    const wUsed = used.map((r) => r.value / stockVal);               // weights within the stocks
    // full two years on SPY's calendar; a stock that listed later is held as cash until its first day
    const dates = hists.SPY.d;
    const daily = {};
    const added = [];
    tick.forEach((t) => {
      const m = new Map(hists[t].d.map((d, i) => [d, hists[t].c[i]]));
      let prev = null;
      daily[t] = dates.map((d) => { const c = m.get(d); const r = c != null && prev != null ? c / prev - 1 : 0; if (c != null) prev = c; return r; });
      if (hists[t].d[0] > dates[0]) added.push(`${t} (listed ${DL.niceDate(hists[t].d[0])})`);
    });
    const cashDay = Math.pow(1 + RF, 1 / 252) - 1;
    const backtest = (ws) => {   // ws = stock weights (sum 1); cash share fixed at cashW; reset to these weights daily
      let v = 100; const pts = [[dates[0], 100]];
      for (let k = 1; k < dates.length; k++) {
        const r = (1 - cashW) * ws.reduce((s, w, i) => s + w * daily[tick[i]][k], 0) + cashW * cashDay;
        v *= 1 + r; pts.push([dates[k], v]);
      }
      return pts;
    };
    const port = backtest(wUsed);
    const lastK = dates.length - 1;
    const spy = dates.map((d, k) => [d, (hists.SPY.c[k] / hists.SPY.c[0]) * 100]);
    const pr = port[lastK][1] / 100 - 1, sr = spy[lastK][1] / 100 - 1;
    let h2 = `<div class="card" style="margin-top:16px"><h3>How this mix did over two years</h3>
      <p class="lede">Today's mix${cashW > 0 ? ` (incl. ${DL.pct(cashW, 0)} cash at ${DL.pct(RF, 0)} a year)` : ""}, kept at these weights since ${DL.niceDate(dates[0])}, using ${DL.term("adjclose", "adjusted closes")} (dividends included). $100 became <b>$${port[lastK][1].toFixed(0)}</b> (${DL.pctSigned(pr)}; worst drop from a high ${DL.pct(maxDD(port), 0)}), against <b>$${spy[lastK][1].toFixed(0)}</b> (${DL.pctSigned(sr)}; worst drop ${DL.pct(maxDD(spy), 0)}) in SPY.
      ${added.length ? `<br><span class="pill warn">added later - held as cash until it listed: ${DL.esc(added.join(", "))}</span>` : ""}${missing.length ? ` <span class="pill warn">left out (no history yet): ${DL.esc(missing.join(", "))}</span>` : ""}</p><div id="a-perf"></div></div>`;

    // sector vs ETF
    const secRows = {};
    used.forEach((r, i) => { const s = r.info.sector; if (DL.SECTOR_ETF[s]) (secRows[s] = secRows[s] || []).push(i); });
    const secKeys = Object.keys(secRows);
    if (secKeys.length) {
      h2 += `<div class="card"><h3>Your stocks in each sector vs that sector's fund</h3><p class="lede">Your holdings in a sector, weighted as you hold them, against the matching sector ETF over the same days.</p><div class="grid2" id="a-sec"></div></div>`;
    }
    // correlation + risk: days when every stock traded (a recent listing shortens this window)
    const al = align(hists, tick);
    const rets = tick.map((t) => logRet(al.px[t]));
    const C = covMatrix(rets);
    const vols = C.map((row, i) => Math.sqrt(row[i]));
    const corr = C.map((row, i) => row.map((x, j) => x / (vols[i] * vols[j] || 1)));
    const rs = riskShares(C, wUsed);
    const winNote = al.dates[0] > dates[0] ? ` Measured from ${DL.niceDate(al.dates[0])}, the first day every stock traded.` : "";
    h2 += `<div class="grid2"><div class="card"><h3>Which stocks move together</h3><p class="lede">Daily ${DL.term("corr", "correlation")}.${winNote} Dark blue = move together; red = move opposite; gray = unrelated.</p><div id="a-corr" style="overflow:auto"></div></div>
      <div class="card"><h3>Each stock's ${DL.term("riskshare", "share of the risk")}</h3><p class="lede">The stocks swing about <b>${DL.pct(rs.vol, 0)}</b> a year${cashW > 0 ? `; with your cash, the whole portfolio about <b>${DL.pct(rs.vol * (1 - cashW), 0)}</b>` : ""} (${DL.term("vol", "volatility")}; SPY: ${DL.pct(Math.sqrt(covMatrix([logRet(hists.SPY.c)])[0][0]), 0)}). Gray = share of the stock money, blue = share of the swings.</p><div id="a-risk"></div></div></div>`;

    // ---------- better mixes (Black-Litterman returns + several ways to split the money)
    const sectors = [...new Set(used.map((r) => r.info.sector).filter(Boolean))];
    const Pm = [], Q0 = [], cf = [], vtxt = [];
    views.forEach((v) => {
      const idx = tick.map((t, i) => (t === v.on || used[i].info.sector === v.on ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) return;
      Pm.push(tick.map((_, i) => (idx.includes(i) ? 1 / idx.length : 0))); Q0.push(v.d); cf.push(v.c);
      vtxt.push(`${v.on} ${DL.pctSigned(v.d, 0)} a year (${v.c >= 0.7 ? "high" : v.c >= 0.45 ? "medium" : "low"} confidence)`);
    });
    const bl = blackLitterman(C, wUsed, Pm, Q0, cf);
    const mu = bl.mu;
    const n = tick.length, cp = Math.max(cap, 1 / n);
    const stat = (ws) => { const v = Math.sqrt(Math.max(dot(ws, mul(C, ws)), 0)); return { ret: RF + (1 - cashW) * dot(ws, mu), vol: (1 - cashW) * v }; };
    const mixes = [{ k: "now", name: "Your mix now", w: wUsed, why: "What you hold today." }];
    if (n > 1) {
      const front = [];
      for (let g = 0; g < 26; g++) { const gamma = Math.pow(10, -0.5 + g * 0.12); const w = meanVar(mu, C, gamma, cp); front.push({ w, ...stat(w) }); }
      const best = front.reduce((a, b) => ((b.ret - RF) / (b.vol || 1e-9) > (a.ret - RF) / (a.vol || 1e-9) ? b : a));
      const nowVol = stat(wUsed).vol;
      const sameRisk = front.filter((f) => f.vol <= nowVol + 0.005).reduce((a, b) => (b.ret > a.ret ? b : a), front[front.length - 1]);
      const minv = meanVar(new Array(n).fill(0), C, 1, cp);
      const R = corr, mdw = meanVar(new Array(n).fill(0), R, 1, 1).map((x, i) => x / (vols[i] || 1));
      const mds = mdw.reduce((a, b) => a + b, 0);
      mixes.push({ k: "sharpe", name: "Best return per unit of risk", w: best.w, why: "Highest expected return for each unit of swing (max Sharpe), using the expected returns below." },
        { k: "samerisk", name: "Highest return at today's risk", w: sameRisk.w, why: "The most expected return without swinging more than your mix does now." },
        { k: "minvar", name: "Least risk", w: minv, why: "The smallest swings possible with these stocks (minimum variance)." },
        { k: "diverse", name: "Most diversified", w: proj(mdw.map((x) => x / mds), cp), why: "Leans on the stocks that move least with the others (lowest covariance - most diversified)." },
        { k: "parity", name: "Equal risk", w: riskParity(C), why: "Every stock causes the same share of the swings." },
        { k: "equal", name: "Equal weight", w: new Array(n).fill(1 / n), why: "Same money in every stock." });
    }
    mixes.forEach((m) => { Object.assign(m, stat(m.w)); m.pts = backtest(m.w); m.tot = m.pts[lastK][1] / 100 - 1; m.dd = maxDD(m.pts); });
    if (!mixes.find((m) => m.k === pick)) pick = mixes[1] ? mixes[1].k : "now";
    const sel = mixes.find((m) => m.k === pick);
    const grand = stockVal + cashVal;
    h2 += `<div class="card"><h3>Your views (${DL.term("bl", "Black-Litterman")})</h3>
      <p class="lede">Start: the returns that would make your current mix the best mix. Then tilt them with what you believe -
      e.g. "Industrials +10% a year, medium confidence". The higher the confidence, the more the expected returns (and the mixes below) move.</p>
      <div class="inline" style="margin:6px 0">
        <select id="v-on">${[...sectors.map((x) => `<option value="${DL.esc(x)}">${DL.esc(x)} (sector)</option>`), ...tick.map((t) => `<option value="${t}">${t}</option>`)].join("")}</select>
        <input type="number" id="v-d" placeholder="+10" step="any" style="width:80px"> % a year more (or less) than now
        <select id="v-c"><option value="0.3">low confidence</option><option value="0.5" selected>medium confidence</option><option value="0.8">high confidence</option></select>
        <button class="btn primary" id="v-add">Add view</button>
        <span class="small muted">Max in one stock</span> <input type="number" id="v-cap" value="${Math.round(cap * 100)}" min="5" max="100" step="5" style="width:64px">%
      </div>
      ${views.length ? `<div class="small">${views.map((v, i) => `<span class="pill">${DL.esc(v.on)} ${DL.pctSigned(v.d, 0)} · ${v.c >= 0.7 ? "high" : v.c >= 0.45 ? "medium" : "low"} <button class="btn small" data-vrm="${i}">x</button></span>`).join(" ")}</div>` : `<div class="small muted">No views yet - expected returns are neutral: they are the returns that make your current mix the best one, so "Best return per unit of risk" will sit close to what you hold. Add a view to move it.</div>`}
      <table class="t" style="margin-top:8px"><tr><th>Stock</th><th class="r">Neutral expected return</th><th class="r">With your views</th><th class="r">Volatility</th></tr>
      ${tick.map((t, i) => `<tr><td><b>${t}</b> <span class="small muted">${DL.esc(used[i].info.sector || "")}</span></td><td class="r num">${DL.pct(RF + bl.pi[i])}</td><td class="r num"><b>${DL.pct(RF + mu[i])}</b></td><td class="r num">${DL.pct(vols[i], 0)}</td></tr>`).join("")}
      </table><p class="small muted">Expected returns = ${DL.pct(RF, 0)} cash rate + extra return for the risk. They are model numbers for comparing mixes, not forecasts.</p></div>`;
    h2 += `<div class="card"><h3>Different ways to split the money</h3>
      <p class="lede">Each mix uses the same stocks${cashW > 0 ? ` and keeps your ${DL.pct(cashW, 0)} cash` : ""}, at most ${DL.pct(cp, 0)} in one stock. "Last 2 years" = how that mix would have done, kept at those weights (it uses hindsight on volatility, so treat it as a check, not a promise).</p>
      <table class="t"><tr><th>Mix</th><th class="r">Expected return / yr</th><th class="r">Expected swings / yr</th><th class="r">Return per risk</th><th class="r">Last 2 years</th><th class="r">vs your mix</th><th class="r">Worst drop</th></tr>
      ${mixes.map((m) => `<tr${m.k === pick ? ' style="background:var(--rule-2)"' : ""}><td><b>${DL.esc(m.name)}</b><div class="small muted">${DL.esc(m.why)}</div></td><td class="r num">${DL.pct(m.ret)}</td><td class="r num">${DL.pct(m.vol)}</td><td class="r num">${((m.ret - RF) / (m.vol || 1e-9)).toFixed(2)}</td><td class="r num">${DL.pctSigned(m.tot)}</td><td class="r num">${m.k === "now" ? "" : DL.pctSigned(m.tot - mixes[0].tot)}</td><td class="r num">${DL.pct(m.dd, 0)}</td></tr>`).join("")}
      </table>
      <div id="a-mix" style="margin-top:10px"></div>
      <div class="inline" style="margin-top:10px"><b>Trades to get to:</b> <select id="v-pick">${mixes.filter((m) => m.k !== "now").map((m) => `<option value="${m.k}"${m.k === pick ? " selected" : ""}>${DL.esc(m.name)}</option>`).join("")}</select></div>
      <table class="t" style="margin-top:6px"><tr><th>Stock</th><th class="r">Now</th><th class="r">Target</th><th class="r">Change ($)</th><th class="r">Change (shares)</th></tr>
      ${tick.map((t, i) => { const now = wUsed[i] * (1 - cashW), tg = sel.w[i] * (1 - cashW), dv = (tg - now) * grand, lp = DL.livePrice(t);
        return `<tr><td><b>${t}</b></td><td class="r num">${DL.pct(now)}</td><td class="r num"><b>${DL.pct(tg)}</b></td><td class="r num">${dv >= 0 ? "+" : ""}${DL.money(dv)}</td><td class="r num">${lp ? (dv >= 0 ? "buy " : "sell ") + Math.abs(dv / lp.p).toFixed(1) : "n/a"}</td></tr>`; }).join("")}
      ${cashW > 0 ? `<tr><td>Cash</td><td class="r num">${DL.pct(cashW)}</td><td class="r num">${DL.pct(cashW)}</td><td class="r num">-</td><td></td></tr>` : ""}
      </table></div>`;
    box.innerHTML = h2;

    DL.chart.line(DL.$("#a-perf"), { series: [{ name: "Your mix", color: "var(--series-1)", points: port }, { name: "SPY (whole market)", color: "var(--series-bench)", points: spy }], baseline: 100, yFormat: (v) => "$" + v.toFixed(0), label: "Your mix vs SPY, $100 start" });
    const COLORS = ["var(--series-bench)", "#257de0", "#e07b25", "#2a9d5c", "#8e44ad", "#c0392b", "#7f8c8d"];
    if (mixes.length > 1) DL.chart.line(DL.$("#a-mix"), { series: mixes.map((m, i) => ({ name: m.name, color: COLORS[i % COLORS.length], points: m.pts })), baseline: 100, yFormat: (v) => "$" + v.toFixed(0), label: "Each mix, $100 two years ago" });
    DL.$("#v-add").addEventListener("click", () => {
      const d = parseFloat(DL.$("#v-d").value);
      if (!DL.isNum(d)) { DL.$("#v-d").focus(); return; }
      views.push({ on: DL.$("#v-on").value, d: d / 100, c: parseFloat(DL.$("#v-c").value) });
      DL.store.set("views", views); analyze();
    });
    DL.$("#v-cap").addEventListener("change", (e) => { const v = parseFloat(e.target.value); if (v > 0) { cap = v / 100; analyze(); } });
    DL.$("#v-pick").addEventListener("change", (e) => { pick = e.target.value; analyze(); });
    out.querySelectorAll("[data-vrm]").forEach((b) => b.addEventListener("click", () => { views.splice(+b.dataset.vrm, 1); DL.store.set("views", views); analyze(); }));
    const secBox = DL.$("#a-sec");
    secKeys.forEach((s) => {
      const etf = DL.SECTOR_ETF[s];
      const idxs = secRows[s];
      const tks = idxs.map((i) => tick[i]);
      if (!hists[etf] || !hists[etf].d) return;
      const em = new Map(hists[etf].d.map((d, i) => [d, hists[etf].c[i]]));
      const sw = idxs.map((i) => wUsed[i]), ssum = sw.reduce((a, b) => a + b, 0);
      let v = 100, ev0 = null, lastE = null;
      const mine = [], fund = [];
      dates.forEach((d, k) => {
        if (k) v *= 1 + idxs.reduce((s, i, j) => s + (sw[j] / ssum) * daily[tick[i]][k], 0);
        const c = em.get(d); if (c != null) lastE = c; if (ev0 == null && c != null) ev0 = c;
        mine.push([d, v]); fund.push([d, lastE != null ? (lastE / ev0) * 100 : 100]);
      });
      const L = dates.length - 1;
      const div = document.createElement("div");
      div.innerHTML = `<div class="small"><b>${DL.esc(s)}</b>: your ${DL.esc(tks.join(", "))} ${DL.pctSigned(mine[L][1] / 100 - 1, 0)} vs ${etf} ${DL.pctSigned(fund[L][1] / 100 - 1, 0)}</div><div></div>`;
      secBox.appendChild(div);
      DL.chart.line(div.lastElementChild, { series: [{ name: "Your " + s.toLowerCase() + " stocks", color: "var(--series-1)", points: mine }, { name: etf, color: "var(--series-bench)", points: fund }], baseline: 100, width: 440, height: 230, yFormat: (v) => "$" + v.toFixed(0) });
    });
    // heatmap
    const hc = `<table class="heat"><tr><th></th>${tick.map((t) => `<th>${DL.esc(t)}</th>`).join("")}</tr>` + tick.map((a, i) => `<tr><th class="row">${DL.esc(a)}</th>${tick.map((b, j) => {
      const v = corr[i][j];
      const word = i === j ? "itself" : v > 0.7 ? "move closely together" : v > 0.4 ? "often move together" : v > 0.15 ? "loosely related" : v > -0.15 ? "mostly unrelated" : "tend to move opposite";
      return `<td style="background:${i === j ? "var(--rule-2)" : DL.chart.divColor(v)};color:${Math.abs(v) > 0.55 ? "#fff" : "var(--ink)"}" data-tip="${DL.esc(i === j ? a : `${a} & ${b}: ${v.toFixed(2)} - ${word}`)}">${i === j ? "" : v.toFixed(2)}</td>`;
    }).join("")}</tr>`).join("") + `</table>`;
    DL.$("#a-corr").innerHTML = tick.length > 1 ? hc : `<div class="empty">Add a second stock to see correlations.</div>`;
    // risk bars: weight (gray) vs risk share (blue)
    DL.$("#a-risk").innerHTML = `<div class="legend"><span><i class="box" style="background:var(--series-bench)"></i>share of the money</span><span><i class="box" style="background:var(--series-1)"></i>share of the swings</span></div>` +
      used.map((r, i) => `<div class="pair" data-tip="${DL.esc(`${r.t}: ${DL.pct(wUsed[i])} of the money, ${DL.pct(rs.share[i])} of the swings`)}"><div class="hb-l"><b>${DL.esc(r.t)}</b></div><div><div class="hb-track thin"><div class="hb-bar" style="left:0;width:${Math.max(0.5, wUsed[i] * 100)}%;background:var(--series-bench)"></div></div><div class="hb-track thin"><div class="hb-bar" style="left:0;width:${Math.max(0.5, Math.max(0, rs.share[i]) * 100)}%;background:var(--series-1)"></div></div></div><div class="hb-v num">${DL.pct(rs.share[i], 0)}</div></div>`).join("");
  };

  const refresh = () => { renderTable(); save(); analyze(); };

  DL.ready.then(() => {
    const hp = DL.hashParams();
    holdings = hp.plan ? fromPlanString(hp.plan) : DL.store.get("plan", []) || [];
    views = DL.store.get("views", []) || [];
    renderTable();
    let analyzed = false;
    DL.tabHooks.alloc = () => { if (!analyzed) { analyzed = true; analyze(); } };
    if (!DL.$("#tab-alloc").hidden) DL.tabHooks.alloc();
    const tIn = DL.$("#h-ticker");
    DL.autocomplete(tIn, () => DL.$("#h-amt").focus());
    const add = () => {
      const t = isCash(tIn.value.trim()) ? "CASH" : DL.resolveTicker(tIn.value);
      const amt = parseFloat(DL.$("#h-amt").value);
      if (!t) { tIn.focus(); tIn.style.borderColor = "var(--bad)"; return; }
      if (!(amt > 0)) { DL.$("#h-amt").focus(); return; }
      tIn.style.borderColor = "";
      addHolding({ t, amt, unit: t === "CASH" ? "usd" : DL.$("#h-unit").value });
      tIn.value = ""; DL.$("#h-amt").value = "";
      refresh();
    };
    DL.$("#h-add").addEventListener("click", add);
    DL.$("#h-amt").addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    DL.$("#h-paste-go").addEventListener("click", () => {
      const lines = DL.$("#h-paste").value.split(/\n/);
      const bad = [];
      let n = 0;
      lines.forEach((l) => { const r = parseLine(l); if (!r) return; if (r.err) bad.push(r.err.trim()); else { addHolding(r); n++; } });
      DL.$("#h-paste-msg").textContent = `Added ${n}.` + (bad.length ? ` Couldn't read: ${bad.slice(0, 5).join("; ")}` : "");
      if (n) { DL.$("#h-paste").value = bad.join("\n"); refresh(); }
    });
    DL.$("#h-table").addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { holdings.splice(+b.dataset.rm, 1); refresh(); } });
    DL.$("#h-table").addEventListener("change", (e) => { const i = e.target.dataset.i; if (i != null) { const v = parseFloat(e.target.value); if (v > 0) { holdings[+i].amt = v; refresh(); } } });
    DL.$("#plan-link").addEventListener("click", (e) => { if (holdings.length) DL.copyLink({ plan: planString() }, e.target); });
    DL.$("#plan-clear").addEventListener("click", () => { if (confirm("Clear all holdings?")) { holdings = []; refresh(); } });
  });
})();
