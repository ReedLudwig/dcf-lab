/* DCF Lab - Odds tab: read DCFs, run 5,000 scenarios, reality check, save, share. */
"use strict";
(() => {
  const DL = window.DL;
  const E = DL.dcf;
  const RUNS = 5000;
  let models = [];

  /* ---------------- units: sheet numbers -> dollars and share counts ---------------- */
  const SCALES = [1, 1e3, 1e6, 1e9];
  const closestScale = (x, ref) => {
    if (!(x > 0) || !(ref > 0)) return null;
    let best = null, err = Infinity;
    SCALES.forEach((s) => { const e = Math.abs(Math.log((x * s) / ref)); if (e < err) { err = e; best = s; } });
    return err < Math.log(4) ? best : null; // within 4x of the company's number
  };

  const rescale = (m, money, netDebt, shares) => {
    m.base *= money;
    if (m.fcf && m.fcf.length) m.fcf = m.fcf.map((x) => x * money);
    if (m.revenue) m.revenue = m.revenue.map((x) => x * money);
    if (DL.isNum(m.netDebt)) m.netDebt *= netDebt;
    if (DL.isNum(m.shares)) m.shares *= shares;
  };

  DL.oddsNormalize = (raw) => {
    const m = JSON.parse(JSON.stringify(raw));
    const co = m.ticker ? DL.company(m.ticker) : null;
    m.notes = m.notes || [];
    if (!m.normalized) {
      let ms = null;
      if (co) {
        const ref = m.baseType === "revenue" ? co.rev_ttm : co.fcf_ttm;
        ms = closestScale(Math.abs(m.base), Math.abs(ref || 0));
        if (ms) m.notes.push(`Money figures read as ${ms === 1 ? "dollars" : ms === 1e3 ? "$ thousands" : ms === 1e6 ? "$ millions" : "$ billions"} (matched to the company's reported ${m.baseType === "revenue" ? "revenue" : "free cash flow"})`);
      }
      if (!ms) ms = m.moneyUnit || (Math.abs(m.base) < 1e7 ? 1e6 : 1);
      let ss = null;
      if (co && co.shares && DL.isNum(m.shares)) ss = closestScale(m.shares, co.shares);
      if (!ss) ss = m.shareUnit || (DL.isNum(m.shares) && m.shares < 1e5 ? 1e6 : 1);
      const abs = m.abs || {}; // cells like "$1.1B" are already in dollars
      m.scale = { money: ms, netDebt: abs.netDebt ? 1 : ms, shares: abs.shares ? 1 : ss };
      rescale(m, m.scale.money, m.scale.netDebt, m.scale.shares);
      m.normalized = true;
      m.v = 1;
    }
    if (!m.id) m.id = (m.ticker || "X") + "-" + Math.random().toString(36).slice(2, 8);
    if (!m.savedAt) m.savedAt = Date.now();
    m.orig = m.orig || { shares: m.shares, netDebt: m.netDebt, wacc: m.wacc, tg: m.tg };
    return m;
  };

  /* The ticker was typed in by hand: the units were guessed without company data, so undo
     that guess and match them again (skipped once any number has been edited). */
  const setTicker = (m, t) => {
    m.ticker = t;
    if (m.scale && !(m.fixed && Object.keys(m.fixed).length)) {
      rescale(m, 1 / m.scale.money, 1 / m.scale.netDebt, 1 / m.scale.shares);
      m.normalized = false;
      delete m.orig;
      return DL.oddsNormalize(m);
    }
    return m;
  };

  /* A shared link can hold anything: keep only entries the page can draw. */
  const usable = (m) => {
    const nums = (a) => Array.isArray(a) && a.every(DL.isNum);
    if (!m || typeof m !== "object" || !nums(m.growth) || !m.growth.length || m.growth.length > 60 || !DL.isNum(m.base)) return false;
    if (m.baseType !== "revenue" && m.baseType !== "fcf") return false;
    if (m.fcf != null && !nums(m.fcf)) return false;
    if (m.margin != null && !nums(m.margin)) return false;
    if (m.baseType === "revenue" && (!m.margin || m.margin.length !== m.growth.length)) return false;
    if (m.notes != null && !Array.isArray(m.notes)) return false;
    return m.ticker == null || typeof m.ticker === "string";
  };

  const save = () => DL.store.set("odds", models.map(strip));
  const strip = (m) => { const o = { ...m }; delete o.sim; return o; };

  /* ---------------- adding files ---------------- */
  const addParsed = (res, name) => {
    const msgs = res.warnings || [];
    if (!res.model) { flash(`${name}: ${msgs.join(" ") || "couldn't read this file."}`, true); return; }
    let m = DL.oddsNormalize(res.model);
    if (msgs.length) m.notes = (m.notes || []).concat(msgs);
    // replace an earlier copy of the same file + ticker
    models = models.filter((x) => !(x.source === m.source && x.ticker === m.ticker));
    models.unshift(m);
    save();
    render();
  };
  const handleFiles = async (files) => {
    DL.$("#odds-msg").innerHTML = "";
    for (const f of Array.from(files)) {
      try { addParsed(await DL.parse.file(f), f.name); }
      catch (e) { flash(`${f.name}: ${e.message}`, true); }
    }
  };
  const flash = (msg, bad) => {
    const box = DL.$("#odds-msg");
    box.insertAdjacentHTML("beforeend", `<div class="banner ${bad ? "bad" : "warn"}"><span class="ico">!</span><div>${DL.esc(msg)}</div></div>`);
  };

  /* ---------------- reality check ---------------- */
  const realityCheck = (m) => {
    const out = [];
    const co = m.ticker ? DL.company(m.ticker) : null;
    const mr = DL.marketRate();
    const fixed = (key) => m.fixed && m.fixed[key];
    if (!co) {
      out.push({ kind: "info", what: "No company data", text: m.ticker ? `We don't have reported numbers for ${DL.esc(m.ticker)} yet (it may not be covered, or the weekly refresh hasn't reached it).` : "Set the ticker above to compare with what the company reports." });
    } else {
      // shares
      if (DL.isNum(co.shares) && DL.isNum(m.shares)) {
        const d = m.shares / co.shares - 1;
        const src = co.shares_src === "reported" ? "reported" : co.shares_src;
        const canFix = co.shares_fixable !== false;
        if (Math.abs(d) > 0.03) out.push({ kind: "flag", what: "Shares look out of date",
          text: `Your sheet uses ${DL.count(m.shares)} shares; the company now has about ${DL.count(co.shares)} (${DL.esc(src)}). Using the company's count would change your value per share by ${DL.pctSigned(d, 0)}.` + (canFix ? "" : " This count comes from the reported share count only, so it isn't offered as a one-click fix."),
          fix: canFix ? { label: `Use ${DL.count(co.shares)}`, key: "shares", value: co.shares } : null });
        else out.push({ kind: "ok", what: "Shares", text: `${DL.count(m.shares)} matches the company's ${DL.count(co.shares)}${fixed("shares") ? " (fixed)" : ""}.` });
      } else if (!DL.isNum(m.shares)) out.push({ kind: "bad", what: "No share count", text: "We couldn't find diluted shares in your sheet, so there's no value per share. Enter it below.", fix: DL.isNum(co.shares) && co.shares_fixable !== false ? { label: `Use ${DL.count(co.shares)}`, key: "shares", value: co.shares } : null });
      // net debt
      if (DL.isNum(co.net_debt)) {
        if (DL.isNum(m.netDebt)) {
          const diff = m.netDebt - co.net_debt;
          const big = Math.abs(diff) > Math.max(0.05 * (co.mcap || 0), 0.1 * Math.abs(co.net_debt), 1e7);
          const perShare = DL.isNum(m.shares) && m.shares > 0 ? diff / m.shares : null;
          const lag = DL.debtLag(co);
          if (big && lag) out.push({ kind: "info", what: "Net debt can't be checked", text: `Your sheet: ${DL.money(m.netDebt)}. Yahoo's last debt figure is from ${DL.niceDate(co.debt_asof)} but its cash figure is from ${DL.niceDate(co.cash_asof)}, so the two don't belong together. Check the company's latest balance sheet.` });
          else if (big) out.push({ kind: "flag", what: "Net debt differs from the latest report",
            text: `Your sheet: ${DL.money(m.netDebt)}. Latest report${co.debt_asof ? " (" + DL.niceDate(co.debt_asof) + ")" : ""}: ${DL.money(co.net_debt)} (debt ${DL.money(co.debt)} - cash ${DL.money(co.cash)}).` + (perShare != null ? ` Worth ${DL.price(Math.abs(perShare))} a share ${diff > 0 ? "more" : "less"} with the reported number.` : ""),
            fix: { label: `Use ${DL.money(co.net_debt)}`, key: "netDebt", value: co.net_debt } });
          else out.push({ kind: "ok", what: "Net debt", text: `${DL.money(m.netDebt)} is close to the reported ${DL.money(co.net_debt)}${fixed("netDebt") ? " (fixed)" : ""}.` });
        } else if (DL.debtLag(co)) out.push({ kind: "bad", what: "No net debt", text: `We couldn't find net debt in your sheet, so the model treats it as zero. Yahoo's debt figure for this company is old (${DL.niceDate(co.debt_asof)}), so enter the number from its latest balance sheet below.` });
        else out.push({ kind: "bad", what: "No net debt", text: `We couldn't find net debt in your sheet, so the model treats it as zero. The company reports ${DL.money(co.net_debt)}.`, fix: { label: `Use ${DL.money(co.net_debt)}`, key: "netDebt", value: co.net_debt } });
      }
      // trailing free cash flow vs year-1 forecast
      const f1 = E.cashFlows(m)[0];
      if (DL.isNum(co.fcf_ttm) && DL.isNum(f1)) {
        const r = co.fcf_ttm !== 0 ? f1 / co.fcf_ttm : null;
        // reported free cash flow is after interest; most DCFs forecast it before interest
        const ri = E.reverseInputs(co, (DL.info(m.ticker) || {}).sector), before = ri.addBack > 0 ? ri.cash : null;
        const near = (x) => x > 0 && f1 / x <= 1.6 && f1 / x >= 0.5;
        const txt = `Your first forecast year has ${DL.money(f1)} of free cash flow; the last 12 months reported ${DL.money(co.fcf_ttm)}${co.fcf_asof ? " (through " + DL.niceDate(co.fcf_asof) + ")" : ""}${before != null ? `, or ${DL.money(before)} before after-tax interest, which is what most DCFs forecast` : ""}.`;
        if (co.fcf_ttm <= 0) out.push({ kind: "flag", what: "Trailing free cash flow is negative", text: txt + " The forecast assumes a turnaround - worth asking what drives it." });
        else if (!near(co.fcf_ttm) && !near(before)) out.push({ kind: "flag", what: "Year-one cash flow is far from the trailing number", text: txt + ` That's ${(before != null ? f1 / before : r).toFixed(1)}x${before != null ? " the figure before interest" : ""}. Ask what changes in year one.` });
        else out.push({ kind: "ok", what: `Trailing ${DL.term("fcf", "free cash flow")}`, text: txt });
      }
      // past growth
      const g3 = E.mean(m.growth.slice(0, 3));
      if (DL.isNum(co.rev_cagr) && DL.isNum(g3) && m.baseType === "revenue") {
        const yrs = co.rev_years || 3;
        const txt = `Your first ${Math.min(3, m.growth.length)} years average ${DL.pct(g3)} growth; revenue grew ${DL.pct(co.rev_cagr)} a year over the last ${yrs} year${yrs > 1 ? "s" : ""}.`;
        if (g3 > co.rev_cagr + 0.05) out.push({ kind: "flag", what: "Growth is well above the company's own history", text: txt + " What makes the next years faster?" });
        else if (g3 < co.rev_cagr - 0.1) out.push({ kind: "flag", what: "Growth is well below the company's history", text: txt + " Could be right if a boom is ending - worth a sentence in the pitch." });
        else out.push({ kind: "ok", what: "Growth vs history", text: txt });
      } else if (DL.isNum(co.fcf_cagr) && m.baseType === "fcf" && DL.isNum(g3)) {
        out.push({ kind: g3 > co.fcf_cagr + 0.05 ? "flag" : "ok", what: "Growth vs history", text: `Your FCF growth averages ${DL.pct(g3)}; reported FCF grew ${DL.pct(co.fcf_cagr)} a year over ${co.fcf_years || 3} years.` });
      }
      (co.notes || []).forEach((n) => out.push({ kind: "info", what: "Data note", text: DL.esc(n) }));
    }
    // discount rate vs market-based
    if (DL.isNum(mr.rate) && DL.isNum(m.wacc)) {
      const d = m.wacc - mr.rate;
      const txt = `Your ${DL.term("wacc", "discount rate")} is ${DL.pct(m.wacc)}. A ${DL.term("market_rate", "market-based rate")} is ${DL.pct(mr.rate)} (${DL.term("tnx", "10-yr Treasury")} ${DL.pct(mr.tnx, 2)} + ${DL.pct(mr.erp, 0)} ${DL.term("erp", "equity premium")}).`;
      if (Math.abs(d) > 0.02) out.push({ kind: "flag", what: d < 0 ? "Discount rate looks low" : "Discount rate looks high", text: txt + (d < 0 ? " A lower rate makes future cash worth more, so the stock looks cheaper than it may be. Cheap debt can fairly bring a blended rate (WACC) a point or so below this, not much more." : " A higher rate is conservative - fine if the business is riskier than average."), fix: { label: `Try ${DL.pct(mr.rate)}`, key: "wacc", value: mr.rate } });
      else out.push({ kind: "ok", what: "Discount rate", text: txt });
    }
    if (DL.isNum(m.tg)) {
      if (m.tg > 0.035) out.push({ kind: "flag", what: "Terminal growth is high", text: `${DL.pct(m.tg)} forever is above the 2-3% most analysts use. No company can outgrow the whole economy forever (roughly 4% a year including inflation), and most of a DCF's value sits in this number.`, fix: { label: "Try 2.5%", key: "tg", value: 0.025 } });
      else if (DL.isNum(mr.tnx) && m.tg > mr.tnx) out.push({ kind: "flag", what: "Terminal growth above the Treasury yield", text: `${DL.pct(m.tg)} forever is above the 10-yr Treasury yield (${DL.pct(mr.tnx, 2)}). That's aggressive.` });
    }
    const edited = m.fixed && Object.keys(m.fixed).length;
    if (DL.isNum(m.sheetValue) && m.sim && DL.isNum(m.baseValue) && !edited) {
      const r = m.baseValue / m.sheetValue - 1;
      if (Math.abs(r) > 0.15) out.push({ kind: "info", what: "Our rebuild differs from your sheet", text: `Your sheet says ${DL.price(m.sheetValue)} a share; our rebuild of the same inputs gives ${DL.price(m.baseValue)} (${DL.pctSigned(r, 0)}). Usually that means a mid-year convention, an exit multiple, or extra items we don't model. Check the inputs below.` });
    }
    return out;
  };

  const probText = (p) => (p == null ? "n/a" : p > 0.99 && p < 1 ? "&gt;99%" : p > 0 && p < 0.01 ? "&lt;1%" : Math.round(p * 100) + "%");

  /* ---------------- one card ---------------- */
  const card = (m) => {
    const info = m.ticker ? DL.info(m.ticker) : null;
    const lp = m.ticker ? DL.livePrice(m.ticker) : null;
    const price = lp ? lp.p : DL.isNum(m.manualPrice) ? m.manualPrice : null;
    const valid = DL.isNum(m.shares) && m.shares > 0 && DL.isNum(m.wacc) && DL.isNum(m.tg) && m.growth.length;
    let sim = null, baseVal = NaN, implied = null;
    if (valid) {
      baseVal = E.value(m);
      // seeded by the inputs alone, so the same DCF gives the same odds on every device
      sim = E.simulate(m, price, RUNS, (m.ticker || "") + JSON.stringify([m.base, m.fcf || [], m.wacc, m.tg, m.shares, m.netDebt || 0, m.growth, m.margin || [], m.cases || {}]));
      implied = E.impliedGrowth(m, price);
    }
    m.sim = sim; m.baseValue = baseVal;
    const g0 = E.mean(m.growth), mg = m.margin && m.margin.length ? E.mean(m.margin) : null;
    const prob = sim && sim.probAbove;
    const checks = realityCheck(m);
    const flags = checks.filter((c) => c.kind === "flag" || c.kind === "bad").length;

    let h = `<article class="stock" data-id="${DL.esc(m.id)}">
      <div class="stock-head">
        <h3>${DL.esc(m.ticker || "Unknown ticker")}</h3>
        <span class="muted">${DL.esc(info ? info.name : "")}${info && info.sector ? " &middot; " + DL.esc(info.sector) : ""}</span>
        <span class="src">from ${DL.esc(m.source || "a shared link")}</span>
        <div class="actions"><button class="btn small" data-act="remove">Remove</button></div>
      </div><div class="stock-body">`;
    if (!m.ticker || !info) h += `<div class="banner warn"><span class="ico">?</span><div>Which stock is this? <span class="ac"><input type="text" data-act="ticker" placeholder="Ticker" style="width:120px"></span> <span class="small muted">We need it for the live price and the reality check.</span></div></div>`;
    if (!valid) h += `<div class="banner bad"><span class="ico">!</span><div>Missing ${[!DL.isNum(m.shares) && "shares", !DL.isNum(m.wacc) && "discount rate", !DL.isNum(m.tg) && "terminal growth"].filter(Boolean).join(", ")}. Fill it in under "What we read" to run the odds.</div></div>`;

    h += `<div class="headline">
      <div><div class="k">Chance it's worth more than today's price</div><div class="v accent">${probText(prob)}</div><div class="s">${sim ? `of ${sim.n.toLocaleString()} runs` : ""}</div></div>
      <div><div class="k">Your DCF, rebuilt</div><div class="v">${DL.isNum(baseVal) ? DL.price(baseVal) : "n/a"}</div><div class="s">${DL.isNum(m.sheetValue) ? `your sheet says ${DL.price(m.sheetValue)}${m.fixed && Object.keys(m.fixed).length ? " (before edits)" : ""}` : "per share, base case"}</div></div>
      <div><div class="k">Today's price</div><div class="v">${price == null ? "n/a" : DL.price(price)}</div><div class="s">${lp ? DL.esc(DL.whenET(lp.t)) : `<input type="number" min="0" step="any" data-act="price" aria-label="Price per share" placeholder="enter price" value="${DL.isNum(m.manualPrice) ? m.manualPrice : ""}" style="width:110px">${DL.isNum(m.manualPrice) ? " by hand" : ""}`}</div></div>
      <div><div class="k">Growth today's price ${DL.term("implied", "implies")}</div><div class="v">${implied == null ? "n/a" : DL.pct(implied)}</div><div class="s">a year, vs your ${DL.pct(g0)}</div></div>
    </div>`;
    if (sim && price != null) {
      h += `<p>In <b>${Math.round(sim.probAbove * sim.n).toLocaleString()} of ${sim.n.toLocaleString()}</b> runs the stock came out worth more than ${DL.price(price)}. The middle outcome is <b>${DL.price(sim.p50)}</b>, and ${DL.term("p10", "8 in 10 runs")} land between <b>${DL.price(sim.p10)}</b> and <b>${DL.price(sim.p90)}</b>. `
        + (implied != null ? `Today's price already assumes about <b>${DL.pct(implied)}</b> growth a year, against your ${DL.pct(g0)}${implied > g0 ? " - the market is more optimistic than your model" : " - your model is more optimistic than the market"}.` : "")
        + `</p>`;
      h += `<div class="hist" data-hist></div>`;
      h += `<p class="small muted">Each run nudges four inputs at once: growth, ${DL.term("margin", "FCF margin")}, ${DL.term("wacc", "discount rate")} and ${DL.term("tg", "terminal growth")}. ${sim.ranges.fromCases ? `Ranges come from your ${DL.term("bearbull", "bear and bull cases")}: about 8 in 10 runs stay inside them.` : "No bear/bull cases were found, so we used standard ranges (growth +/-3 points, margin +/-15%, rate +/-1 point, terminal +/-0.5 point)."} This tests your own assumptions; it isn't the chance the stock goes up.</p>`;
    }

    // what we read
    const rg = sim ? sim.ranges : E.ranges(m);
    const rangeTxt = (r, f) => (r ? `${f(Math.min(r.low, r.high))} to ${f(Math.max(r.low, r.high))}` : "");
    const row = (label, key, valHtml, where, rngHtml) => `<tr><td>${label}</td><td class="r">${valHtml}</td><td class="small">${rngHtml || ""}</td><td class="where">${DL.esc(where || "")}</td></tr>`;
    const inPct = (key, v) => `<input type="number" step="0.1" data-edit="${key}" value="${DL.isNum(v) ? (v * 100).toFixed(2) : ""}">%`;
    const inMoney = (key, v, scale) => `<input type="number" step="any" data-edit="${key}" data-scale="${scale}" value="${DL.isNum(v) ? +(v / scale).toFixed(3) : ""}">`;
    h += `<details ${valid ? "" : "open"} style="margin-top:14px"><summary><b>What we read from your file</b> <span class="small muted">(edit any number - results update)</span></summary>
      <table class="t" style="margin-top:8px"><tr><th>Input</th><th class="r">Value</th><th>Range used in the runs</th><th class="where">Found at</th></tr>
      ${row(m.baseType === "revenue" ? "Starting revenue (last actual year)" : `Starting ${DL.term("fcf", "free cash flow")}`, "base", inMoney("base", m.base, 1e6) + " $M", m.found && (m.found.revenue || m.found.fcf))}
      ${row(`Average yearly growth (${m.growth.length} yrs)`, "growth", inPct("growth", g0), m.found && m.found.growth, rangeTxt(rg.growth, DL.pct))}
      ${mg != null ? row(`Average ${DL.term("margin", "FCF margin")}`, "margin", inPct("margin", mg), m.found && (m.found.margin || m.found.fcf), rangeTxt(rg.margin, DL.pct)) : ""}
      ${row(DL.term("wacc", "Discount rate (WACC)"), "wacc", inPct("wacc", m.wacc), m.found && m.found.wacc, rangeTxt(rg.wacc, DL.pct))}
      ${row(DL.term("tg", "Terminal growth"), "tg", inPct("tg", m.tg), m.found && m.found.tg, rangeTxt(rg.tg, DL.pct))}
      ${row(DL.term("shares", "Diluted shares"), "shares", inMoney("shares", m.shares, 1e6) + " M", m.found && m.found.shares)}
      ${row(DL.term("netdebt", "Net debt"), "netDebt", inMoney("netDebt", m.netDebt, 1e6) + " $M", m.found && (m.found.netDebt || m.found.debt))}
      </table>
      <p class="small muted" style="margin-top:6px">Yearly growth used: ${m.growth.map((g) => DL.pct(g)).join(", ")}${m.margin && m.margin.length ? `. FCF margin by year: ${m.margin.map((x) => DL.pct(x)).join(", ")}` : ""}.
      ${m.cases && m.cases.bear ? ` Bear case: ${caseTxt(m.cases.bear)}. Bull case: ${caseTxt(m.cases.bull)}.` : ""}</p>
      ${(m.notes || []).length ? `<ul class="plain small muted">${m.notes.map((n) => `<li>${DL.esc(n)}</li>`).join("")}</ul>` : ""}
      </details>`;

    h += `<div style="margin-top:16px"><h3>Reality check <span class="pill ${flags ? "warn" : ""}">${flags ? flags + " to question" : "nothing major"}</span></h3>
      <p class="small muted" style="margin:2px 0 6px">Your inputs next to what the company reports and what the market pays.</p>
      <ul class="checks">${checks.map((c) => `<li><span class="ic ${c.kind}">${c.kind === "ok" ? "&#10003;" : c.kind === "info" ? "i" : "!"}</span>
        <div><div class="what">${c.what}</div><div class="small">${c.text}</div></div>
        <div>${c.fix ? `<button class="btn small" data-fix="${c.fix.key}" data-val="${c.fix.value}">${DL.esc(c.fix.label)}</button>` : ""}</div></li>`).join("")}</ul></div>`;
    h += `</div></article>`;
    return h;
  };
  const caseTxt = (c) => [DL.isNum(c.growth) && `growth ${DL.pct(c.growth)}`, DL.isNum(c.margin) && `margin ${DL.pct(c.margin)}`, DL.isNum(c.wacc) && `rate ${DL.pct(c.wacc)}`, DL.isNum(c.tg) && `terminal ${DL.pct(c.tg)}`].filter(Boolean).join(", ") || "n/a";

  const render = () => {
    const box = DL.$("#odds-list");
    DL.$("#odds-count").textContent = models.length ? `${models.length} DCF${models.length > 1 ? "s" : ""} saved on this device (numbers only, never the files)` : "";
    if (!models.length) { box.innerHTML = `<div class="card empty" style="margin-top:16px">No DCFs yet. Drop one in above, or try the sample.</div>`; return; }
    box.innerHTML = models.map(card).join("");
    models.forEach((m) => {
      const art = box.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
      const el = art && art.querySelector("[data-hist]");
      const lp = m.ticker ? DL.livePrice(m.ticker) : null;
      const price = lp ? lp.p : m.manualPrice;
      if (el && m.sim) DL.chart.hist(el, { values: m.sim.values, marker: price, markerLabel: `today ${DL.price(price)}` });
      const tin = art && art.querySelector('[data-act="ticker"]');
      if (tin) DL.autocomplete(tin, (t) => { const tt = DL.resolveTicker(t); if (tt) { const i = models.indexOf(m); models[i] = setTicker(m, tt); save(); render(); } });
    });
    save();
  };

  const findModel = (el) => { const art = el.closest("article.stock"); return art && models.find((m) => m.id === art.dataset.id); };
  const applyEdit = (m, key, v) => {
    if (!DL.isNum(v)) return;
    const own = m.fcf && m.fcf.length === m.growth.length; // the sheet's own cash flows: move them with the edit
    if (key === "growth") {
      const d = v - E.mean(m.growth);
      if (own) m.fcf = E.cashFlows(m, d, 0);
      m.growth = m.growth.map((g) => g + d);
    } else if (key === "margin") {
      const d = v - E.mean(m.margin);
      if (own) m.fcf = E.cashFlows(m, 0, d);
      m.margin = m.margin.map((x) => x + d);
    } else if (key === "base") {
      if (!(v > 0)) return;
      const k = v / m.base;
      if (own && Number.isFinite(k)) m.fcf = m.fcf.map((x) => x * k);
      if (m.revenue && Number.isFinite(k)) m.revenue = m.revenue.map((x) => x * k);
      m.base = v;
    } else if (key === "shares") {
      if (!(v > 0)) return;
      m.shares = v;
    } else m[key] = v;
    m.fixed = m.fixed || {};
    m.fixed[key] = true;
  };

  DL.odds = { applyEdit, realityCheck, setTicker, usable }; // for tests/

  /* ---------------- wiring ---------------- */
  if (DL.$("#drop")) DL.ready.then(() => {
    const hp = DL.hashParams();
    const fromLink = hp.odds ? DL.decode(hp.odds) : null;
    models = [].concat(DL.store.get("odds", []) || []).filter(usable);
    if (hp.odds && !(Array.isArray(fromLink) && fromLink.some(usable))) flash("That link is damaged or incomplete, so there was nothing to open.", true);
    if (Array.isArray(fromLink)) {
      fromLink.filter(usable).reverse().forEach((m) => { const n = DL.oddsNormalize(m); models = models.filter((x) => x.id !== n.id); models.unshift(n); });
    }
    // the results are saved now; drop them from the address so a reload keeps later edits
    if (hp.odds) history.replaceState(null, "", location.pathname + location.search);
    models = models.map((m) => DL.oddsNormalize(m));
    render();

    const drop = DL.$("#drop");
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => handleFiles(e.dataTransfer.files));
    DL.$("#file").addEventListener("change", (e) => { handleFiles(e.target.files); e.target.value = ""; });
    DL.$("#try-sample").addEventListener("click", async () => {
      try {
        const r = await fetch("samples/Sample_DCF_DY.xlsx");
        if (!r.ok) throw new Error("sample not found");
        addParsed(DL.parse.buffer(await r.arrayBuffer(), "Sample_DCF_DY.xlsx"), "Sample");
      } catch (e) { flash("Couldn't load the sample: " + e.message, true); }
    });
    DL.$("#odds-link").addEventListener("click", (e) => {
      if (!models.length) return flash("Nothing to share yet. Add a DCF first.");
      DL.copyLink({ odds: DL.encode(models.map((m) => { const o = strip(m); delete o.orig; return o; })) }, e.target);
    });
    DL.$("#odds-clear").addEventListener("click", () => { if (confirm("Remove all saved DCF results from this device?")) { models = []; save(); render(); } });

    const list = DL.$("#odds-list");
    list.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const m = findModel(b);
      if (!m) return;
      if (b.dataset.act === "remove") { models = models.filter((x) => x !== m); save(); render(); }
      if (b.dataset.fix) { applyEdit(m, b.dataset.fix, parseFloat(b.dataset.val)); save(); render(); }
    });
    list.addEventListener("change", (e) => {
      const inp = e.target;
      const m = findModel(inp);
      if (!m) return;
      if (inp.dataset.act === "price") { const v = parseFloat(inp.value); if (v > 0) m.manualPrice = v; save(); render(); return; }
      const key = inp.dataset.edit;
      if (!key) return;
      const raw = parseFloat(inp.value);
      if (!Number.isFinite(raw)) return;
      const v = inp.dataset.scale ? raw * parseFloat(inp.dataset.scale) : raw / 100;
      applyEdit(m, key, v);
      save();
      render();
    });
  });
})();
