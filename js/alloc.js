/* DCF Lab - Allocation tab: where the money is, two-year performance vs SPY and each
   sector's fund, correlations, share of risk, and an equal-risk (risk-parity) split. */
"use strict";
(() => {
  const DL = window.DL;
  let holdings = []; // [{t, amt, unit: "sh"|"usd"}]

  const save = () => DL.store.set("plan", holdings);
  const parseLine = (line) => {
    const s = line.replace(/,/g, " ").replace(/\t/g, " ").trim();
    if (!s || s.startsWith("#")) return null;
    const m = s.match(/^([A-Za-z][A-Za-z0-9.\-\/^]{0,9})\s+(\$)?\s*([\d.]+)\s*(\$|usd|dollars|shares|sh)?$/i);
    if (!m) return { err: line };
    const t = DL.resolveTicker(m[1]);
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
    return amt > 0 && DL.info(t.toUpperCase()) ? { t: t.toUpperCase(), amt, unit: usd ? "usd" : "sh" } : null;
  }).filter(Boolean);

  const renderTable = () => {
    const box = DL.$("#h-table");
    if (!holdings.length) { box.innerHTML = `<div class="empty">No holdings yet. Add a ticker above or paste a list.</div>`; return; }
    box.innerHTML = `<table class="t"><tr><th>Stock</th><th>Sector</th><th class="r">Amount</th><th class="r">Price</th><th class="r">Value</th><th></th></tr>` +
      holdings.map((h, i) => {
        const info = DL.info(h.t) || {}, lp = DL.livePrice(h.t);
        const val = valueOf(h);
        return `<tr><td><b>${DL.esc(h.t)}</b> <span class="muted small">${DL.esc(info.name || "")}</span> ${DL.priceNote(h.t)}</td><td class="small">${DL.esc(info.sector || "")}</td>
          <td class="r"><input type="number" min="0" step="any" value="${h.amt}" data-i="${i}" style="width:90px"> ${h.unit === "usd" ? "$" : "sh"}</td>
          <td class="r num">${lp ? DL.price(lp.p) : "n/a"}</td><td class="r num">${DL.isNum(val) ? DL.money(val) : "n/a"}</td>
          <td class="r"><button class="btn small" data-rm="${i}">Remove</button></td></tr>`;
      }).join("") + `</table>`;
  };
  const valueOf = (h) => {
    if (h.unit === "usd") return h.amt;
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
    const rows = holdings.map((h) => ({ ...h, value: valueOf(h), info: DL.info(h.t) || {} })).filter((r) => DL.isNum(r.value) && r.value > 0);
    if (!rows.length) { out.innerHTML = ""; return; }
    const total = rows.reduce((s, r) => s + r.value, 0);
    rows.forEach((r) => (r.w = r.value / total));

    // where the money is
    const bySector = {};
    rows.forEach((r) => { const s = r.info.sector || "Other"; bySector[s] = (bySector[s] || 0) + r.value; });
    let html = `<div class="grid2" style="margin-top:16px">
      <div class="card"><h3>Where the money is</h3><p class="lede">${DL.money(total)} across ${rows.length} stock${rows.length > 1 ? "s" : ""}, at live prices.</p><div id="a-w"></div></div>
      <div class="card"><h3>By sector</h3><p class="lede">Each stock's sector, as the S&amp;P classifies it.</p><div id="a-s"></div></div></div>`;
    html += `<div id="a-hist"><div class="card" style="margin-top:16px"><div class="empty">Loading two years of daily prices&hellip;</div></div></div>`;
    out.innerHTML = html;
    DL.chart.hbars(DL.$("#a-w"), { rows: rows.slice().sort((a, b) => b.value - a.value).map((r) => ({ label: r.t, value: r.w, text: `${DL.pct(r.w)} · ${DL.money(r.value)}`, tip: `${r.t} ${r.info.name || ""}: ${DL.money(r.value)} (${DL.pct(r.w)} of the total)` })) });
    DL.chart.hbars(DL.$("#a-s"), { rows: Object.entries(bySector).sort((a, b) => b[1] - a[1]).map(([s, v]) => ({ label: s, value: v / total, text: DL.pct(v / total), tip: `${s}: ${DL.money(v)}` })) });

    // histories
    const etfs = [...new Set(rows.map((r) => DL.SECTOR_ETF[r.info.sector]).filter(Boolean))];
    const need = [...new Set([...rows.map((r) => r.t), "SPY", ...etfs])];
    const hists = {};
    await Promise.all(need.map(async (t) => (hists[t] = await DL.history(t))));
    if (id !== runId) return;
    const missing = rows.filter((r) => !hists[r.t] || !hists[r.t].d || hists[r.t].d.length < 40).map((r) => r.t);
    const used = rows.filter((r) => !missing.includes(r.t));
    const box = DL.$("#a-hist");
    if (used.length < 1 || !hists.SPY) { box.innerHTML = `<div class="card" style="margin-top:16px"><div class="empty">No price history yet for these stocks${missing.length ? " (" + missing.join(", ") + ")" : ""}. The update job fills it in over its next runs.</div></div>`; return; }
    const tick = used.map((r) => r.t);
    const al = align(hists, [...tick, "SPY"]);
    if (al.dates.length < 40) { box.innerHTML = `<div class="card" style="margin-top:16px"><div class="empty">Not enough overlapping history to compare.</div></div>`; return; }
    const lastK = al.dates.length - 1;
    const wUsed = used.map((r) => r.value / used.reduce((s, x) => s + x.value, 0));
    const shares = used.map((r, i) => wUsed[i] / al.px[r.t][lastK]); // today's mix held over the whole period
    const port = indexSeries(al.dates, al.px, tick, shares);
    const spy = al.dates.map((d, k) => [d, (al.px.SPY[k] / al.px.SPY[0]) * 100]);
    const pr = port[lastK][1] / 100 - 1, sr = spy[lastK][1] / 100 - 1;
    const short = al.dates[0] > (hists.SPY.d[0] || "");
    let h2 = `<div class="card" style="margin-top:16px"><h3>How this mix did over two years</h3>
      <p class="lede">Today's mix held since ${DL.niceDate(al.dates[0])}, using ${DL.term("adjclose", "adjusted closes")} (dividends included). $100 became <b>$${port[lastK][1].toFixed(0)}</b> (${DL.pctSigned(pr)}), against <b>$${spy[lastK][1].toFixed(0)}</b> (${DL.pctSigned(sr)}) in SPY.
      ${short ? `<span class="pill warn">starts later because not every stock has two years of prices</span>` : ""}${missing.length ? ` <span class="pill warn">left out (no history yet): ${DL.esc(missing.join(", "))}</span>` : ""}</p><div id="a-perf"></div></div>`;

    // sector vs ETF
    const secRows = {};
    used.forEach((r, i) => { const s = r.info.sector; if (DL.SECTOR_ETF[s]) (secRows[s] = secRows[s] || []).push(i); });
    const secKeys = Object.keys(secRows);
    if (secKeys.length) {
      h2 += `<div class="card"><h3>Your stocks in each sector vs that sector's fund</h3><p class="lede">Your holdings in a sector, weighted as you hold them, against the matching sector ETF over the same days.</p><div class="grid2" id="a-sec"></div></div>`;
    }
    // correlation + risk
    const rets = tick.map((t) => logRet(al.px[t]));
    const C = covMatrix(rets);
    const vols = C.map((row, i) => Math.sqrt(row[i]));
    const corr = C.map((row, i) => row.map((x, j) => x / (vols[i] * vols[j] || 1)));
    const rs = riskShares(C, wUsed);
    const rp = tick.length > 1 ? riskParity(C) : [1];
    const rpRisk = riskShares(C, rp);
    h2 += `<div class="grid2"><div class="card"><h3>Which stocks move together</h3><p class="lede">Daily ${DL.term("corr", "correlation")} over the period. Dark blue = move together; red = move opposite; gray = unrelated.</p><div id="a-corr" style="overflow:auto"></div></div>
      <div class="card"><h3>Each stock's ${DL.term("riskshare", "share of the risk")}</h3><p class="lede">The portfolio swings about <b>${DL.pct(rs.vol, 0)}</b> a year (${DL.term("vol", "volatility")}; SPY: ${DL.pct(Math.sqrt(covMatrix([logRet(al.px.SPY)])[0][0]), 0)}). Gray = share of the money, blue = share of the swings.</p><div id="a-risk"></div></div></div>`;
    h2 += `<div class="card"><h3>An ${DL.term("parity", "equal-risk split")}</h3><p class="lede">Weights where every stock causes the same share of the swings. Bumpy stocks get less money, steady ones more. This mix would swing about <b>${DL.pct(rpRisk.vol, 0)}</b> a year.</p>
      <table class="t"><tr><th>Stock</th><th class="r">Now</th><th class="r">Share of risk now</th><th class="r">Equal-risk weight</th><th class="r">Change at today's total</th><th class="r">Volatility</th></tr>
      ${used.map((r, i) => `<tr><td><b>${DL.esc(r.t)}</b></td><td class="r num">${DL.pct(wUsed[i])}</td><td class="r num">${DL.pct(rs.share[i])}</td><td class="r num"><b>${DL.pct(rp[i])}</b></td><td class="r num">${DL.money((rp[i] - wUsed[i]) * used.reduce((s, x) => s + x.value, 0))}</td><td class="r num">${DL.pct(vols[i], 0)}</td></tr>`).join("")}
      </table><p class="small muted" style="margin-top:8px">Equal risk isn't "best" - it ignores which stocks you think will do well. It's a starting point for asking whether one name is quietly driving the whole portfolio.</p></div>`;
    box.innerHTML = h2;

    DL.chart.line(DL.$("#a-perf"), { series: [{ name: "Your mix", color: "var(--series-1)", points: port }, { name: "SPY (whole market)", color: "var(--series-bench)", points: spy }], baseline: 100, yFormat: (v) => "$" + v.toFixed(0), label: "Your mix vs SPY, $100 start" });
    const secBox = DL.$("#a-sec");
    secKeys.forEach((s) => {
      const etf = DL.SECTOR_ETF[s];
      const idxs = secRows[s];
      const tks = idxs.map((i) => tick[i]);
      if (!hists[etf] || !hists[etf].d) return;
      const a2 = align(hists, [...tks, etf]);
      if (a2.dates.length < 40) return;
      const L = a2.dates.length - 1;
      const sh = idxs.map((i) => wUsed[i] / a2.px[tick[i]][L]);
      const mine = indexSeries(a2.dates, a2.px, tks, sh);
      const fund = a2.dates.map((d, k) => [d, (a2.px[etf][k] / a2.px[etf][0]) * 100]);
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
    renderTable();
    let analyzed = false;
    DL.tabHooks.alloc = () => { if (!analyzed) { analyzed = true; analyze(); } };
    if (!DL.$("#tab-alloc").hidden) DL.tabHooks.alloc();
    const tIn = DL.$("#h-ticker");
    DL.autocomplete(tIn, () => DL.$("#h-amt").focus());
    const add = () => {
      const t = DL.resolveTicker(tIn.value);
      const amt = parseFloat(DL.$("#h-amt").value);
      if (!t) { tIn.focus(); tIn.style.borderColor = "var(--bad)"; return; }
      if (!(amt > 0)) { DL.$("#h-amt").focus(); return; }
      tIn.style.borderColor = "";
      addHolding({ t, amt, unit: DL.$("#h-unit").value });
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
