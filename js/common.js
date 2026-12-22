/* DCF Lab - shared helpers: data loading, market clock, formatting, glossary,
   tooltips, ticker autocomplete, link encoding, tabs. No framework. */
"use strict";
const DL = (window.DL = window.DL || {});

/* ------------------------------------------------------------------ basics */
DL.esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
DL.isNum = (x) => typeof x === "number" && Number.isFinite(x); // 0 counts; NaN/null don't
DL.$ = (sel, root) => (root || document).querySelector(sel);
DL.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
DL.median = (arr) => {
  const v = arr.filter(DL.isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/* ------------------------------------------------------------------ formatting */
DL.money = (x, digits) => {
  if (!DL.isNum(x)) return "n/a";
  const a = Math.abs(x), s = x < 0 ? "-" : "";
  const d = digits == null ? 1 : digits;
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(d)}T`;
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(d)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(d)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(d)}K`;
  return `${s}$${a.toFixed(2)}`;
};
DL.price = (x) => (DL.isNum(x) ? (x < 0 ? "-$" : "$") + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "n/a");
DL.pct = (x, d) => (DL.isNum(x) ? (x * 100).toFixed(d == null ? 1 : d) + "%" : "n/a");
DL.pctSigned = (x, d) => (DL.isNum(x) ? (x >= 0 ? "+" : "") + (x * 100).toFixed(d == null ? 1 : d) + "%" : "n/a");
DL.count = (x) => {
  if (!DL.isNum(x)) return "n/a";
  const a = Math.abs(x);
  if (a >= 1e9) return (x / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return (x / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (x / 1e3).toFixed(1) + "K";
  return x.toFixed(0);
};

/* ------------------------------------------------------------------ market clock
   Same rules as scripts/marketclock.py: US Eastern with DST by rule, NYSE holidays. */
const MC = (DL.clock = {});
MC.nthWeekday = (y, m, wd, n) => { // m: 1-12, wd: 0=Sun..6=Sat (JS), n=-1 last
  if (n > 0) {
    const d = new Date(Date.UTC(y, m - 1, 1));
    const shift = (wd - d.getUTCDay() + 7) % 7;
    return new Date(Date.UTC(y, m - 1, 1 + shift + 7 * (n - 1)));
  }
  const last = new Date(Date.UTC(y, m, 0));
  const shift = (last.getUTCDay() - wd + 7) % 7;
  return new Date(Date.UTC(y, m - 1, last.getUTCDate() - shift));
};
MC.offsetHours = (utcMs) => {
  const y = new Date(utcMs).getUTCFullYear();
  const start = MC.nthWeekday(y, 3, 0, 2).getTime() + 7 * 3600e3;  // 2nd Sun Mar, 2am EST = 7:00 UTC
  const end = MC.nthWeekday(y, 11, 0, 1).getTime() + 6 * 3600e3;   // 1st Sun Nov, 2am EDT = 6:00 UTC
  return utcMs >= start && utcMs < end ? -4 : -5;
};
MC.eastern = (utcMs) => { // returns {y,m,d,h,min,dow,iso,minutes}
  const t = utcMs == null ? Date.now() : utcMs;
  const d = new Date(t + MC.offsetHours(t) * 3600e3);
  const iso = d.toISOString().slice(0, 10);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(),
    dow: d.getUTCDay(), iso, minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
};
const isoOf = (dt) => dt.toISOString().slice(0, 10);
const addDays = (dt, n) => new Date(dt.getTime() + n * 86400e3);
MC.easter = (y) => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
};
MC.observed = (dt) => { const w = dt.getUTCDay(); return w === 6 ? addDays(dt, -1) : w === 0 ? addDays(dt, 1) : dt; };
MC._hcache = {};
MC.holidays = (y) => {
  if (MC._hcache[y]) return MC._hcache[y];
  const h = new Set();
  const ny = new Date(Date.UTC(y, 0, 1));
  if (ny.getUTCDay() === 0) h.add(isoOf(addDays(ny, 1))); else if (ny.getUTCDay() !== 6) h.add(isoOf(ny));
  h.add(isoOf(MC.nthWeekday(y, 1, 1, 3)));
  h.add(isoOf(MC.nthWeekday(y, 2, 1, 3)));
  h.add(isoOf(addDays(MC.easter(y), -2)));
  h.add(isoOf(MC.nthWeekday(y, 5, 1, -1)));
  if (y >= 2022) h.add(isoOf(MC.observed(new Date(Date.UTC(y, 5, 19)))));
  h.add(isoOf(MC.observed(new Date(Date.UTC(y, 6, 4)))));
  h.add(isoOf(MC.nthWeekday(y, 9, 1, 1)));
  h.add(isoOf(MC.nthWeekday(y, 11, 4, 4)));
  h.add(isoOf(MC.observed(new Date(Date.UTC(y, 11, 25)))));
  return (MC._hcache[y] = h);
};
MC.earlyClose = (iso) => {
  const y = +iso.slice(0, 4), hol = MC.holidays(y);
  const j3 = new Date(Date.UTC(y, 6, 3)), c24 = new Date(Date.UTC(y, 11, 24));
  const set = new Set([isoOf(addDays(MC.nthWeekday(y, 11, 4, 4), 1))]);
  if (j3.getUTCDay() % 6 !== 0 && !hol.has(isoOf(j3))) set.add(isoOf(j3));
  if (c24.getUTCDay() % 6 !== 0 && !hol.has(isoOf(c24))) set.add(isoOf(c24));
  return set.has(iso);
};
MC.isOpen = (utcMs) => {
  const e = MC.eastern(utcMs);
  if (e.dow === 0 || e.dow === 6 || MC.holidays(e.y).has(e.iso)) return false;
  const close = MC.earlyClose(e.iso) ? 13 * 60 : 16 * 60;
  return e.minutes >= 9 * 60 + 30 && e.minutes < close;
};
DL.whenET = (epochSec) => {
  if (!DL.isNum(epochSec)) return "unknown time";
  const ms = epochSec * 1000, e = MC.eastern(ms);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][e.m - 1];
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][e.dow];
  const h12 = ((e.h + 11) % 12) + 1, ap = e.h < 12 ? "AM" : "PM";
  return `${dow} ${mon} ${e.d}, ${h12}:${String(e.min).padStart(2, "0")} ${ap} ET`;
};
DL.age = (sec) => {
  if (!DL.isNum(sec) || sec < 0) return "";
  if (sec < 90 * 60) return Math.round(sec / 60) + " min";
  if (sec < 48 * 3600) return (sec / 3600).toFixed(1).replace(/\.0$/, "") + " hours";
  return Math.round(sec / 86400) + " days";
};
DL.niceDate = (iso) => {
  if (!iso) return "n/a";
  const [y, m, d] = iso.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${d}, ${y}`;
};

/* ------------------------------------------------------------------ data */
DL.data = { sectors: {}, prices: null, fund: null, stats: null, hist: {} };
DL.SECTOR_ETF = {
  "Information Technology": "XLK", "Financials": "XLF", "Health Care": "XLV", "Consumer Discretionary": "XLY",
  "Consumer Staples": "XLP", "Energy": "XLE", "Industrials": "XLI", "Materials": "XLB", "Utilities": "XLU",
  "Real Estate": "XLRE", "Communication Services": "XLC",
};
async function getJSON(url, tries) {
  tries = tries == null ? 2 : tries;
  try {
    const r = await fetch(url, { cache: "no-cache" });
    if (r.status === 404) return null; // not published yet
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    if (tries > 0) { await new Promise((res) => setTimeout(res, 400)); return getJSON(url, tries - 1); }
    throw e;
  }
}
DL.ready = (async () => {
  const opt = (p) => getJSON(p).catch(() => null);
  const [sectors, prices, fund, stats, status] = await Promise.all([
    opt("sectors.json"), opt("data/prices.json"), opt("data/fundamentals.json"), opt("data/stats.json"), opt("data/status.json")]);
  DL.data.sectors = sectors || {};
  DL.data.prices = prices;
  DL.data.fund = fund;
  DL.data.stats = stats;
  DL.data.status = status;
  return DL.data;
})();
DL.history = async (t) => {
  if (DL.data.hist[t] !== undefined) return DL.data.hist[t];
  const name = t.toUpperCase().replace(/[^A-Z0-9-]/g, "_") + ".json";
  const h = await getJSON("data/history/" + name).catch(() => null);
  DL.data.hist[t] = h;
  return h;
};
DL.info = (t) => DL.data.sectors[t] || null;
DL.company = (t) => (DL.data.fund && DL.data.fund.companies && DL.data.fund.companies[t]) || null;
DL.statsFor = (t) => (DL.data.stats && DL.data.stats.stats && DL.data.stats.stats[t]) || null;
/* Live price: {p, t, ageSec, stale} or null. A price kept from an earlier run shows its age. */
DL.livePrice = (t) => {
  const P = DL.data.prices && DL.data.prices.prices && DL.data.prices.prices[t];
  if (!P || !DL.isNum(P.p)) return null;
  const ref = (DL.data.prices.prices.SPY && DL.data.prices.prices.SPY.t) || DL.data.prices.generated_t;
  const behind = DL.isNum(ref) && DL.isNum(P.t) ? ref - P.t : 0;
  return { p: P.p, t: P.t, ageSec: Date.now() / 1000 - P.t, behindSec: behind, stale: behind > 6 * 3600 };
};
/* Yahoo sometimes stops sending a company's debt (often because it was paid off) while cash
   keeps updating. Days the debt figure is behind the cash figure, or 0 when they match. */
DL.debtLag = (co) => {
  if (!co || !co.debt_asof || !co.cash_asof) return 0;
  const days = (Date.parse(co.cash_asof) - Date.parse(co.debt_asof)) / 86400e3;
  return days > 100 ? Math.round(days) : 0;
};
/* "last price 2026-12-08" for a ticker the job flagged as no longer trading, else null. */
DL.stoppedTrading = (t) => (DL.data.status && DL.data.status.stopped_trading && DL.data.status.stopped_trading[t]) || null;
DL.marketRate = () => {
  const p = DL.data.prices;
  const tnx = p && p.tnx && DL.isNum(p.tnx.y) ? p.tnx.y / 100 : null;
  const erp = (p && DL.isNum(p.erp)) ? p.erp : 0.05;
  return { tnx, erp, rate: tnx == null ? null : tnx + erp };
};
DL.priceNote = (t) => {
  const lp = DL.livePrice(t);
  if (!lp) return `<span class="pill warn">no price</span>`;
  if (DL.stoppedTrading(t)) return `<span class="pill warn" title="No new price for two or more market days. Usually the company was bought or delisted.">stopped trading? ${DL.esc(DL.stoppedTrading(t))}</span>`;
  if (lp.stale) return `<span class="pill warn" title="Yahoo didn't send a new price, so this is the last one we had">price from ${DL.esc(DL.whenET(lp.t))} (${DL.age(lp.behindSec)} old)</span>`;
  return "";
};

/* ------------------------------------------------------------------ freshness strip */
DL.renderFresh = () => {
  const p = DL.data.prices;
  let html, stale = false, banner = "";
  if (!p) {
    html = `<span><span class="dot" style="background:var(--bad)"></span>No price data yet.</span>`;
    banner = `<div class="banner bad"><span class="ico">!</span><div>The price job hasn't run yet. On GitHub: Actions &rarr; prices &rarr; Run workflow. Locally: <code>python scripts/fetch_prices.py --force</code>.</div></div>`;
  } else {
    const ref = (p.prices && p.prices.SPY && p.prices.SPY.t) || p.generated_t;
    const age = Date.now() / 1000 - ref;
    const open = MC.isOpen(Date.now());
    stale = open && age > 90 * 60;
    html = `<span><span class="dot"></span>Prices from <b>${DL.esc(DL.whenET(ref))}</b>${open ? ` (${DL.age(age)} ago)` : ""}</span>` +
      `<span>Daily history through the ${DL.esc(DL.niceDate(p.latest_close))} close</span>` +
      `<span>Market ${open ? "open now" : "closed now"}</span>` +
      (p.tnx && DL.isNum(p.tnx.y) ? `<span>${DL.term("tnx", "10-yr Treasury")} ${p.tnx.y.toFixed(2)}%</span>` : "");
    if (stale) banner = `<div class="banner warn"><span class="ico">!</span><div>These prices are <b>${DL.age(age)}</b> old and the market is open. The update job is meant to run every 30 minutes, but GitHub often starts it hours late. Numbers below use the older prices.</div></div>`;
  }
  DL.$$("[data-fresh]").forEach((el) => {
    el.className = "fresh" + (stale ? " stale" : "");
    el.innerHTML = html;
    const prev = el.nextElementSibling;
    if (prev && prev.classList.contains("banner")) prev.remove();
    if (banner) el.insertAdjacentHTML("afterend", banner);
  });
  const st = DL.data.status;
  const foot = DL.$("#foot-status");
  if (foot && st) foot.textContent = `Last update run: ${st.finished ? DL.whenET(Date.parse(st.finished) / 1000) : "n/a"}`;
};

/* ------------------------------------------------------------------ glossary + tooltips */
DL.GLOSSARY = {
  bl: "Black-Litterman: starts from the returns that would make a mix the best one, then blends in your own views (how much more bullish you are on a stock or sector, and how sure you are).",
  dcf: "Discounted cash flow: adds up the cash a company should make in future years, shrunk back to today's dollars.",
  fcf: "Free cash flow: cash from the business after paying for equipment and buildings. What could go to owners.",
  ttm: "Trailing 12 months: the last four reported quarters added up.",
  wacc: "Discount rate (WACC): the yearly return investors demand. Higher means future cash is worth less today.",
  tg: "Terminal growth: how fast cash flow grows forever after the forecast years. Usually near inflation, 2-3%.",
  netdebt: "Net debt: debt minus cash. Subtracted from the business's value to get what the shares are worth.",
  shares: "Diluted shares: every share that exists or could exist from options. Value per share = equity value / shares.",
  margin: "Free cash flow margin: free cash flow as a share of revenue.",
  mc: "Monte Carlo: rerunning the model many times with slightly different inputs to see the range of outcomes.",
  implied: "Growth the price implies: the yearly growth that makes the DCF value equal today's price, all else unchanged.",
  tnx: "10-year US Treasury yield: what the government pays to borrow for 10 years. The 'safe' rate.",
  erp: "Equity premium: the extra return investors want for owning stocks instead of Treasuries. We use 5%.",
  market_rate: "Market-based rate: 10-year Treasury yield + a 5% equity premium. A simple, outside check on the discount rate.",
  fcfyield: "Free cash flow yield: free cash flow divided by market value. Like an earnings yield, but in cash.",
  mcap: "Market value (market cap): share price times number of shares - what the stock market says the company is worth.",
  ev: "Enterprise value: market value plus net debt - the price of the whole business, owners and lenders together.",
  unlevered: "Cash flow before interest: free cash flow with after-tax interest added back (21% tax). It belongs to lenders and shareholders together, so it is the right match for enterprise value.",
  reverse: "Reverse DCF: instead of guessing growth to get a value, start from today's price and solve for the growth it needs.",
  vol: "Volatility: how much the price typically swings in a year. 20% means a normal year lands within about +/-20%.",
  beta: "Beta: how much the stock moves when the whole market moves 1%. 1.0 = in step, above 1 = moves more.",
  maxdd: "Biggest drop: the largest fall from a high point to a later low over the period.",
  corr: "Correlation: +1 = always move together, 0 = unrelated, -1 = move opposite. Lower helps spread risk.",
  riskshare: "Share of risk: how much of the portfolio's ups and downs come from this stock. Big, bumpy, in-step stocks carry more.",
  parity: "Equal-risk split (risk parity): weights chosen so every stock causes the same share of the portfolio's swings.",
  cagr: "Growth per year (CAGR): the steady yearly rate that gets you from the first number to the last.",
  bearbull: "Bear / base / bull: your pessimistic, middle and optimistic cases.",
  p10: "Range: 8 out of 10 of the 5,000 runs landed between these two values.",
  adjclose: "Adjusted close: the closing price corrected for dividends and splits, so returns compare fairly.",
};
DL.term = (key, label) => `<span class="term" tabindex="0" data-tip="${DL.esc(DL.GLOSSARY[key] || key)}">${label}</span>`;
(() => {
  let tip;
  const show = (e, text) => {
    tip = tip || DL.$("#tip");
    if (!tip) return;
    tip.innerHTML = text;
    tip.hidden = false;
    const x = Math.min(e.clientX + 14, window.innerWidth - 300), y = e.clientY + 16;
    tip.style.left = x + "px";
    tip.style.top = (y + tip.offsetHeight > window.innerHeight ? e.clientY - tip.offsetHeight - 10 : y) + "px";
  };
  DL.showTip = show;
  DL.hideTip = () => { if (tip) tip.hidden = true; };
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (el) show(e, DL.esc(el.getAttribute("data-tip")));
  });
  document.addEventListener("mousemove", (e) => {
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (el) show(e, DL.esc(el.getAttribute("data-tip")));
  });
  document.addEventListener("mouseout", (e) => { if (e.target.closest && e.target.closest("[data-tip]")) DL.hideTip(); });
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (el) { const r = el.getBoundingClientRect(); show({ clientX: r.left, clientY: r.bottom }, DL.esc(el.getAttribute("data-tip"))); }
  });
  document.addEventListener("focusout", () => DL.hideTip());
})();

/* ------------------------------------------------------------------ autocomplete */
DL.searchTickers = (q, limit) => {
  q = (q || "").trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const [t, v] of Object.entries(DL.data.sectors)) {
    const tl = t.toLowerCase(), nl = (v.name || "").toLowerCase();
    let score = -1;
    if (tl === q) score = 0;
    else if (tl.startsWith(q)) score = 1;
    else if (nl.startsWith(q)) score = 2;
    else if (nl.includes(" " + q)) score = 3;
    else if (nl.includes(q)) score = 4;
    if (score >= 0) out.push({ t, name: v.name, sector: v.sector, score });
  }
  out.sort((a, b) => a.score - b.score || a.t.length - b.t.length || a.t.localeCompare(b.t));
  return out.slice(0, limit || 8);
};
DL.resolveTicker = (s) => {
  const t = (s || "").trim().toUpperCase().replace(/\./g, "-");
  if (DL.data.sectors[t]) return t;
  const hits = DL.searchTickers(s, 1);
  return hits.length && hits[0].score <= 2 ? hits[0].t : null;
};
DL.autocomplete = (input, onPick) => {
  const box = input.parentElement;
  const ul = document.createElement("ul");
  ul.className = "ac-list";
  ul.hidden = true;
  ul.setAttribute("role", "listbox");
  box.appendChild(ul);
  let items = [], sel = -1;
  const render = () => {
    ul.innerHTML = items.map((it, i) => `<li role="option" data-i="${i}" aria-selected="${i === sel}"><b>${DL.esc(it.t)}</b><span>${DL.esc(it.name)}</span></li>`).join("");
    ul.hidden = !items.length;
  };
  const pick = (i) => { const it = items[i]; if (!it) return; input.value = it.t; ul.hidden = true; items = []; onPick && onPick(it.t); };
  input.addEventListener("input", () => { items = DL.searchTickers(input.value, 8); sel = items.length ? 0 : -1; render(); });
  input.addEventListener("keydown", (e) => {
    if (ul.hidden) { if (e.key === "Enter") onPick && onPick(DL.resolveTicker(input.value) || input.value.trim().toUpperCase()); return; }
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); render(); e.preventDefault(); }
    else if (e.key === "Enter") { pick(sel >= 0 ? sel : 0); e.preventDefault(); }
    else if (e.key === "Escape") { ul.hidden = true; }
  });
  ul.addEventListener("mousedown", (e) => { const li = e.target.closest("li"); if (li) { pick(+li.dataset.i); e.preventDefault(); } });
  input.addEventListener("blur", () => setTimeout(() => (ul.hidden = true), 120));
};

/* ------------------------------------------------------------------ links */
DL.encode = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
DL.decode = (s) => {
  try {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
    const bin = atob(b64);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch (e) { return null; }
};
DL.hashParams = () => {
  const out = {};
  location.hash.replace(/^#/, "").split("&").forEach((kv) => {
    const i = kv.indexOf("=");
    try { if (i > 0) out[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* damaged link: skip that part */ }
  });
  return out;
};
DL.copyLink = async (params, btn) => {
  const hash = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const url = location.origin + location.pathname + "#" + hash;
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { /* clipboard blocked */ }
  if (!ok) window.prompt("Copy this link:", url);
  if (btn) { const t = btn.textContent; btn.textContent = ok ? "Link copied" : t; setTimeout(() => (btn.textContent = t), 1600); }
  return url;
};
DL.store = {
  get(k, d) { try { const v = localStorage.getItem("dcflab." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("dcflab." + k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } },
};

/* ------------------------------------------------------------------ tabs */
DL.tabHooks = {};
DL.showTab = (name) => {
  if (!DL.$$("section.tab").some((s) => s.id === "tab-" + name)) return; // unknown name in a link
  DL.$$("nav.tabs button").forEach((b) => { const on = b.dataset.tab === name; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
  DL.$$("section.tab").forEach((s) => (s.hidden = s.id !== "tab-" + name));
  if (DL.tabHooks[name]) DL.tabHooks[name]();
};
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("nav.tabs button");
  if (b) DL.showTab(b.dataset.tab);
});
// Left/right arrows move between tabs, as screen readers and keyboard users expect.
document.addEventListener("keydown", (e) => {
  const b = e.target.closest && e.target.closest("nav.tabs button");
  if (!b || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
  const all = DL.$$("nav.tabs button"), next = all[(all.indexOf(b) + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
  DL.showTab(next.dataset.tab);
  next.focus();
});
DL.ready.then(() => {
  DL.renderFresh();
  setInterval(DL.renderFresh, 60 * 1000);
  const hp = DL.hashParams();
  if (hp.plan) DL.showTab("alloc");
  else if (hp.market) DL.showTab("market");
  else if (hp.tab) DL.showTab(hp.tab);
});
// A pasted link changes only the hash; reload so the tabs read it.
window.addEventListener("hashchange", () => location.reload());
