/* DCF Lab - Market check tab: FCF yield vs sector, reverse DCF vs past growth, volatility. */
"use strict";
(() => {
  const DL = window.DL;
  const E = DL.dcf;
  let current = null, reqOverride = null, tgOverride = null;

  const sectorRank = (t, sector, key) => {
    const S = (DL.data.stats && DL.data.stats.stats) || {};
    const mine = S[t] && S[t][key];
    if (!DL.isNum(mine)) return null;
    const peers = Object.entries(S).filter(([k, v]) => k !== t && (DL.info(k) || {}).sector === sector && DL.isNum(v[key])).map(([, v]) => v[key]);
    if (peers.length < 5) return null;
    return { below: peers.filter((x) => x < mine).length / peers.length, n: peers.length };
  };

  const render = async (t) => {
    const out = DL.$("#market-out");
    const info = DL.info(t);
    if (!info) { out.innerHTML = `<div class="card empty">We don't cover ${DL.esc(t)}. Covered: the Russell 1000, the S&amp;P 500 and a few extra names (see README to add one).</div>`; return; }
    current = t;
    history.replaceState(null, "", "#market=" + encodeURIComponent(t));
    const co = DL.company(t), st = DL.statsFor(t), lp = DL.livePrice(t);
    const sec = info.sector, isBench = sec === "Benchmark";
    const med0 = (DL.data.fund && DL.data.fund.sector_medians && DL.data.fund.sector_medians[sec]) || {};
    const med = (med0.n || 0) >= 5 ? med0 : { n: med0.n || 0 }; // a "median" of 1-4 companies isn't a benchmark
    const mr = DL.marketRate();
    const etf = DL.SECTOR_ETF[sec];
    const isFin = sec === "Financials" || sec === "Real Estate";

    // numbers
    const fcfY = co && DL.isNum(co.fcf_ttm) && co.mcap ? co.fcf_ttm / co.mcap : null;
    const ri = E.reverseInputs(co, sec), firm = ri.basis === "firm"; // cash flow and value that belong together
    const lag = DL.debtLag(co);
    const young = st && st.n < 253, short = st && st.n < 480; // listed for under a year / under two years
    const r = reqOverride != null ? reqOverride : mr.rate;
    const tg = tgOverride != null ? tgOverride : (DL.isNum(r) ? Math.min(0.025, r - 0.01) : 0.025);
    const rev = co ? E.reverse(ri.cash, ri.target, r, tg, 10) : { g: null, why: "no company data yet" };
    const volRank = isBench ? null : sectorRank(t, sec, "vol1y");

    // plain-English bullets
    const b = [];
    if (fcfY != null) b.push(`Over the last 12 months it turned <b>${DL.money(co.fcf_ttm)}</b> of ${DL.term("fcf", "free cash flow")} - <b>${DL.pct(fcfY)}</b> of its ${DL.term("mcap", "market value")} of ${DL.money(co.mcap)}. ` + (DL.isNum(med.fcf_yield) ? `The typical ${DL.esc(sec)} stock: ${DL.pct(med.fcf_yield)}. ${Math.abs(fcfY - med.fcf_yield) < 0.0025 ? "That's about the same cash per dollar as the typical peer." : fcfY > med.fcf_yield ? "You get more cash per dollar than the typical peer." : "You get less cash per dollar than the typical peer - the market expects more growth, or the business needs heavy spending."}` : `Too few ${DL.esc(sec)} companies have data yet for a sector comparison.`));
    if (rev.g != null && !rev.floor && !rev.cap) b.push(`To be worth today's price at a ${DL.pct(r)} required return, ${firm && ri.addBack > 0 ? DL.term("unlevered", "cash flow before interest") : "free cash flow"} (${DL.money(ri.cash)}) has to ${rev.g < 0 ? "change" : "grow"} about <b>${DL.pct(rev.g)} a year for 10 years</b>, then ${DL.pct(tg)} forever.` + (DL.isNum(co.rev_cagr) ? ` For comparison, revenue grew ${DL.pct(co.rev_cagr)} a year over the last ${co.rev_years || 3} years${DL.isNum(co.fcf_cagr) ? ` and free cash flow ${DL.pct(co.fcf_cagr)}` : ""}.` : ""));
    else if (rev.why) b.push(`Reverse DCF: not meaningful here - ${DL.esc(rev.why)}.`);
    if (st && DL.isNum(st.vol1y)) b.push(`The price swings about <b>${DL.pct(st.vol1y, 0)}</b> in a typical year (${DL.term("vol", "volatility")}${young ? ", measured only since it listed" : ""})${volRank ? ` - bumpier than ${Math.round(volRank.below * 100)}% of ${DL.esc(sec)} stocks` : ""}. Its biggest drop ${short ? "since it listed" : "in two years"} was ${DL.pct(st.maxdd, 0)}.`);
    if (st && DL.isNum(st.beta)) b.push(`When the market moves 1%, it has tended to move ${st.beta.toFixed(2)}% (${DL.term("beta", "beta")}).`);
    if (lag) b.push(`Yahoo's last debt figure is from ${DL.niceDate(co.debt_asof)}, but its cash figure is from ${DL.niceDate(co.cash_asof)}. The debt may have been paid off since, so don't rely on net debt here.`);
    else if (!isFin && co && DL.isNum(co.net_debt) && DL.isNum(co.fcf_ttm) && co.fcf_ttm > 0 && co.net_debt > 0) b.push(`Net debt is ${DL.money(co.net_debt)}, about ${(co.net_debt / co.fcf_ttm).toFixed(1)} years of free cash flow.`);
    if (!lag && !isFin && co && DL.isNum(co.net_debt) && co.net_debt < 0) b.push(`It holds more cash than debt (net cash ${DL.money(-co.net_debt)}).`);
    if (isFin) b.push(`<i>For banks, insurers and REITs, free cash flow and debt don't mean what they do for other companies (deposits count as debt, loans as investing). Use these numbers with care.</i>`);

    let h = `<div class="card" style="margin-top:16px">
      <div class="inline" style="justify-content:space-between;align-items:baseline">
        <div><h2>${DL.esc(t)} <span class="muted" style="font-weight:450">${DL.esc(info.name)}</span></h2><div class="small muted">${DL.esc(sec)}</div></div>
        <div style="text-align:right"><div class="bignum">${lp ? DL.price(lp.p) : "n/a"}</div><div class="small muted">${lp ? DL.esc(DL.whenET(lp.t)) : "no price yet"} ${DL.priceNote(t)}</div></div>
      </div>
      ${b.length ? `<h3 style="margin-top:14px">The numbers in plain English</h3><ul class="plain">${b.map((x) => `<li>${x}</li>`).join("")}</ul>` : ""}
      ${!co && !isBench ? `<div class="banner warn" style="margin-top:12px"><span class="ico">!</span><div>No reported financials yet - the weekly refresh hasn't reached this company. Price and volatility still work.</div></div>` : ""}
    </div>`;

    if (!isBench) h += `<div class="grid3" style="margin-top:16px">
      <div class="card"><h3>${DL.term("fcfyield", "Cash yield")}</h3><p class="lede">Last 12 months of free cash flow / market value.</p><div id="m-y"></div>
        <p class="small muted" style="margin-top:8px">Higher = more cash for each dollar you pay. Sector median is across ${med.n || 0} covered ${DL.esc(sec)} companies.</p></div>
      <div class="card"><h3>${DL.term("reverse", "Growth the price needs")}</h3><p class="lede">Yearly cash-flow growth for 10 years that makes today's price fair.</p><div id="m-r"></div>
        <div class="inline small" style="margin-top:10px"><label class="nowrap">Required return <input type="number" step="0.1" id="m-req" value="${DL.isNum(r) ? (r * 100).toFixed(1) : ""}">%</label> <label class="nowrap">Growth after year 10 <input type="number" step="0.1" id="m-tg" value="${(tg * 100).toFixed(1)}">%</label></div>
        <p class="small muted" style="margin-top:6px">Required return = ${DL.term("tnx", "10-yr Treasury")} ${DL.pct(mr.tnx, 2)} + ${DL.pct(mr.erp, 0)} ${DL.term("erp", "equity premium")}. ${ri.target == null ? "" : firm ? `Compares ${ri.addBack > 0 ? `${DL.term("unlevered", "cash flow before interest")} (${DL.money(co.fcf_ttm)} reported + ${DL.money(ri.addBack)} after-tax interest)` : "free cash flow"} with ${DL.term("ev", "enterprise value")} ${DL.money(ri.target)}.` : `Compares free cash flow with ${DL.term("mcap", "market value")} ${DL.money(ri.target)}${sec === "Financials" ? ", because debt is part of how a financial company runs" : ", because its interest or debt isn't reported"}.`}</p></div>
      <div class="card"><h3>How bumpy</h3><p class="lede">${DL.term("vol", "Volatility")}: typical yearly swing.</p><div id="m-v"></div></div>
    </div>`;
    h += `<div class="card" style="margin-top:16px"><h3>${short ? "Prices since it listed" : "Two years of prices"}</h3><p class="lede">$100 invested <span id="m-from">${short ? "at the start" : "two years ago"}</span>, dividends included, against SPY${etf ? " and the " + etf + " sector fund" : ""}.</p><div id="m-chart"><div class="empty">Loading&hellip;</div></div></div>`;
    if (co) {
      h += `<div class="grid2" style="margin-top:16px"><div class="card"><h3>Balance sheet and cash</h3><div class="kv" style="margin-top:8px">
        <div class="k">${DL.term("mcap", "Market value")}</div><div class="v">${DL.money(co.mcap)}</div>
        <div class="k">Shares</div><div class="v">${DL.count(co.shares)} <span class="small muted">(${DL.esc(co.shares_src || "n/a")})</span></div>
        <div class="k">Debt</div><div class="v">${DL.money(co.debt)}${lag ? ` <span class="small muted">(${DL.esc(DL.niceDate(co.debt_asof))})</span>` : ""}</div>
        <div class="k">Cash and short-term investments</div><div class="v">${DL.money(co.cash)}</div>
        <div class="k">${DL.term("netdebt", "Net debt")}</div><div class="v">${DL.money(co.net_debt)}</div>
        <div class="k">Interest expense (12 months)</div><div class="v">${DL.money(co.interest)}</div>
        <div class="k">Revenue (12 months)</div><div class="v">${DL.money(co.rev_ttm)}</div>
        <div class="k">${DL.term("fcf", "Free cash flow")} (12 months)</div><div class="v">${DL.money(co.fcf_ttm)}</div>
        </div><p class="small muted" style="margin-top:8px">Latest report: ${DL.esc(DL.niceDate([co.debt_asof, co.cash_asof, co.fcf_asof].filter(Boolean).sort().pop()))}. Financials refreshed ${co.fetched ? DL.esc(DL.whenET(co.fetched)) : "n/a"}.${co.currency && co.currency !== "USD" ? ` Reported in ${DL.esc(co.currency)}, shown in US dollars.` : ""}</p></div>
        <div class="card"><h3>Growth history</h3><p class="lede">Yearly revenue and free cash flow (as reported${co.currency && co.currency !== "USD" ? ", " + DL.esc(co.currency) : ""}).</p>
        <table class="t"><tr><th>Year ended</th><th class="r">Revenue</th><th class="r">Free cash flow</th></tr>
        ${(co.rev_hist || []).map((rh) => { const f = (co.fcf_hist || []).find((x) => x[0] === rh[0]); return `<tr><td>${DL.esc(DL.niceDate(rh[0]))}</td><td class="r num">${DL.money(rh[1]).replace("$", co.currency && co.currency !== "USD" ? "" : "$")}</td><td class="r num">${f ? DL.money(f[1]).replace("$", co.currency && co.currency !== "USD" ? "" : "$") : "n/a"}</td></tr>`; }).join("") || `<tr><td colspan="3" class="muted">No yearly history from Yahoo.</td></tr>`}
        </table>
        ${(co.notes || []).length ? `<ul class="plain small muted" style="margin-top:8px">${co.notes.map((n) => `<li>${DL.esc(n)}</li>`).join("")}</ul>` : ""}</div></div>`;
    }
    out.innerHTML = h;

    if (!isBench) {
      DL.chart.hbars(DL.$("#m-y"), { empty: "No free cash flow or market value yet.", rows: [
        { label: t, value: fcfY, text: DL.pct(fcfY), color: "var(--series-1)" },
        { label: `${sec} median`, value: med.fcf_yield, text: DL.pct(med.fcf_yield), color: "var(--series-bench)" }] });
      DL.chart.hbars(DL.$("#m-r"), { empty: rev.why || "Not enough data.", rows: [
        { label: "Price needs", value: rev.g, text: rev.g == null ? "n/a" : (rev.floor ? "< " : rev.cap ? "> " : "") + DL.pct(rev.g), color: "var(--series-1)", tip: "Yearly free cash flow growth for 10 years that makes today's price fair" },
        { label: "Revenue, past", value: co && co.rev_years ? co.rev_cagr : null, text: co && DL.isNum(co.rev_cagr) ? `${DL.pct(co.rev_cagr)} (${co.rev_years}y)` : "n/a", color: "var(--series-bench)" },
        { label: "FCF, past", value: co && co.fcf_cagr, text: co && DL.isNum(co.fcf_cagr) ? `${DL.pct(co.fcf_cagr)} (${co.fcf_years}y)` : "n/a", color: "var(--series-bench)" }] });
      if (rev.g == null && rev.why) DL.$("#m-r").insertAdjacentHTML("beforeend", `<p class="small muted">${DL.esc(rev.why)}.</p>`);
      const spySt = DL.statsFor("SPY");
      DL.chart.hbars(DL.$("#m-v"), { empty: "No price history yet.", rows: [
        { label: young ? `${t}, since listing` : `${t}, 1 year`, value: st && st.vol1y, text: DL.pct(st && st.vol1y, 0), color: "var(--series-1)" },
        { label: `${t}, 2 years`, value: st && !short ? st.vol2y : null, text: DL.pct(st && st.vol2y, 0), color: "var(--series-1)" },
        { label: `${sec} median`, value: med.vol1y, text: DL.pct(med.vol1y, 0), color: "var(--series-bench)" },
        { label: "SPY", value: spySt && spySt.vol1y, text: DL.pct(spySt && spySt.vol1y, 0), color: "var(--series-bench)" }] });
      if (st) DL.$("#m-v").insertAdjacentHTML("beforeend", `<div class="kv small" style="margin-top:10px"><div class="k">${DL.term("beta", "Beta")}</div><div class="v">${DL.isNum(st.beta) ? st.beta.toFixed(2) : "n/a"}</div><div class="k">${DL.term("maxdd", short ? "Biggest drop since listing" : "Biggest drop, 2 yrs")}</div><div class="v">${DL.pct(st.maxdd, 0)}</div><div class="k">1-year return</div><div class="v">${DL.pctSigned(st.ret1y, 0)}</div></div>`);
      const reRun = () => { const a = parseFloat(DL.$("#m-req").value), g = parseFloat(DL.$("#m-tg").value); reqOverride = Number.isFinite(a) ? a / 100 : null; tgOverride = Number.isFinite(g) ? g / 100 : null; render(t); };
      DL.$("#m-req").addEventListener("change", reRun);
      DL.$("#m-tg").addEventListener("change", reRun);
    }
    const names = [t, "SPY", etf].filter((x, i, a) => x && a.indexOf(x) === i);
    const hs = await Promise.all(names.map((x) => DL.history(x)));
    if (current !== t) return;
    const H = hs[0];
    if (!H || !H.d || H.d.length < 10) { DL.$("#m-chart").innerHTML = `<div class="empty">No price history yet.</div>`; return; }
    const maps = hs.map((x) => (x && x.d ? new Map(x.d.map((d, i) => [d, x.c[i]])) : null));
    const dates = H.d.filter((d) => maps.every((m) => !m || m.has(d)));
    const ser = names.map((nm, i) => {
      const m = maps[i];
      if (!m) return null;
      const v0 = m.get(dates[0]);
      return { name: nm === t ? t : nm === "SPY" ? "SPY (market)" : nm + " (sector fund)", color: i === 0 ? "var(--series-1)" : i === 1 ? "var(--series-bench)" : "var(--series-2)", dash: i === 2, points: dates.map((d) => [d, (m.get(d) / v0) * 100]) };
    }).filter(Boolean);
    if (dates.length) DL.$("#m-from").textContent = `on ${DL.niceDate(dates[0])}`;
    DL.chart.line(DL.$("#m-chart"), { series: ser, baseline: 100, yFormat: (v) => "$" + v.toFixed(0), label: `${t} vs SPY` });
  };

  if (DL.$("#m-ticker")) DL.ready.then(() => {
    const inp = DL.$("#m-ticker");
    const go = (v) => { const t = DL.resolveTicker(v || inp.value); if (t) { reqOverride = tgOverride = null; inp.value = t; render(t); } else if (inp.value.trim()) DL.$("#market-out").innerHTML = `<div class="card empty">No covered stock matches "${DL.esc(inp.value)}".</div>`; };
    DL.autocomplete(inp, go);
    DL.$("#m-go").addEventListener("click", () => go());
    const hp = DL.hashParams();
    DL.tabHooks.market = () => { if (!current) { const t = hp.market || "UNP"; inp.value = t; go(t); } };
    if (!DL.$("#tab-market").hidden) DL.tabHooks.market();
  });
})();
