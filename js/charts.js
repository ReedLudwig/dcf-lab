/* DCF Lab - small hand-made SVG/HTML charts with hover tooltips. */
"use strict";
(() => {
  const DL = window.DL;
  const C = (DL.chart = {});
  const NS = "http://www.w3.org/2000/svg";

  const niceTicks = (lo, hi, n) => {
    if (!(hi > lo)) { hi = lo + 1; }
    const span = hi - lo, step0 = span / Math.max(1, n);
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  };
  C.niceTicks = niceTicks;

  /* Draw at the size the chart has on the page, so text stays readable on a phone. */
  const widthOf = (el, opt) => opt.width || Math.max(320, Math.min(1080, Math.round(el.clientWidth) || 760));

  /* Line chart over dates. series: [{name, color, points: [[iso, value], ...], dash}] */
  C.line = (el, opt) => {
    const W = widthOf(el, opt), H = opt.height || 260, m = { l: 48, r: 14, t: 10, b: 26 };
    const series = opt.series.filter((s) => s.points && s.points.length);
    el.innerHTML = "";
    if (!series.length) { el.innerHTML = `<div class="empty">No price history yet.</div>`; return; }
    const dates = series[0].points.map((p) => p[0]);
    const n = dates.length;
    let lo = Infinity, hi = -Infinity;
    series.forEach((s) => s.points.forEach((p) => { if (DL.isNum(p[1])) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); } }));
    if (opt.baseline != null) { lo = Math.min(lo, opt.baseline); hi = Math.max(hi, opt.baseline); }
    const pad = (hi - lo) * 0.06 || 1;
    lo -= pad; hi += pad;
    const x = (i) => m.l + (i / Math.max(1, n - 1)) * (W - m.l - m.r);
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    const fmt = opt.yFormat || ((v) => v.toFixed(0));
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${DL.esc(opt.label || "line chart")}">`;
    svg += `<g class="grid">`;
    niceTicks(lo, hi, 4).forEach((t) => { svg += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`; });
    svg += `</g>`;
    if (opt.baseline != null) svg += `<line class="base" x1="${m.l}" x2="${W - m.r}" y1="${y(opt.baseline)}" y2="${y(opt.baseline)}"/>`;
    // x labels: first of each quarter-ish
    const step = Math.max(1, Math.round(n / Math.max(3, Math.min(7, Math.floor(W / 95)))));
    for (let i = 0; i < n && x(i) < W - m.r - 16; i += step) {
      const d = dates[i];
      svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : "middle"}">${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+d.slice(5, 7) - 1]} ${d.slice(2, 4)}</text>`;
    }
    series.slice().reverse().forEach((s) => {
      let dpath = "", pen = false;
      s.points.forEach((p, i) => {
        if (!DL.isNum(p[1])) { pen = false; return; }
        dpath += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(p[1]).toFixed(1);
        pen = true;
      });
      svg += `<path d="${dpath}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" ${s.dash ? 'stroke-dasharray="4 3"' : ""}/>`;
    });
    // direct end labels
    series.forEach((s) => {
      const last = s.points[s.points.length - 1];
      if (last && DL.isNum(last[1])) svg += `<circle cx="${x(n - 1)}" cy="${y(last[1])}" r="3.5" fill="${s.color}" stroke="#fff" stroke-width="2"/>`;
    });
    svg += `<line class="xh" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="#b9b4a8" stroke-dasharray="3 3" visibility="hidden"/>`;
    svg += `<rect class="hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>`;
    svg += `</svg>`;
    el.insertAdjacentHTML("beforeend", (opt.legend !== false ? legend(series) : "") + `<div class="chart">${svg}</div>`);
    const s = el.querySelector("svg"), hit = s.querySelector(".hit"), xh = s.querySelector(".xh");
    hit.addEventListener("mousemove", (e) => {
      const r = s.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (n - 1))));
      xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i)); xh.setAttribute("visibility", "visible");
      const rows = series.map((ss) => { const p = ss.points[i]; return `<div><i style="display:inline-block;width:9px;height:3px;background:${ss.color};vertical-align:middle;margin-right:6px"></i>${DL.esc(ss.name)}: <b>${p && DL.isNum(p[1]) ? fmt(p[1]) : "n/a"}</b></div>`; }).join("");
      DL.showTip(e, `<div style="opacity:.75">${DL.esc(DL.niceDate(dates[i]))}</div>${rows}`);
    });
    hit.addEventListener("mouseleave", () => { xh.setAttribute("visibility", "hidden"); DL.hideTip(); });
  };

  const legend = (series) => `<div class="legend">${series.map((s) => `<span><i style="background:${s.dash ? `repeating-linear-gradient(90deg, ${s.color} 0 4px, transparent 4px 7px)` : s.color}"></i>${DL.esc(s.name)}</span>`).join("")}</div>`;
  C.legend = legend;

  /* Histogram of simulated values with a marker line (today's price). */
  C.hist = (el, opt) => {
    const W = widthOf(el, opt), H = opt.height || 230, m = { l: 14, r: 14, t: 30, b: 26 };
    const v = opt.values.filter(DL.isNum).slice().sort((a, b) => a - b);
    el.innerHTML = "";
    if (v.length < 10) { el.innerHTML = `<div class="empty">Not enough valid runs to draw.</div>`; return; }
    // clip the far tails so a few extreme runs don't squash the picture
    let lo = v[Math.floor(v.length * 0.01)], hi = v[Math.floor(v.length * 0.99)];
    if (DL.isNum(opt.marker)) { lo = Math.min(lo, opt.marker); hi = Math.max(hi, opt.marker); }
    if (!(hi > lo)) hi = lo + 1;
    const bins = opt.bins || (W < 520 ? 24 : 40), bw = (hi - lo) / bins, counts = new Array(bins).fill(0);
    let off = 0; // runs beyond the drawn range: counted and stated, not piled into the end bars
    v.forEach((x) => { const k = x === hi ? bins - 1 : Math.floor((x - lo) / bw); if (k >= 0 && k < bins) counts[k]++; else off++; });
    const maxC = Math.max(...counts);
    const x = (val) => m.l + ((val - lo) / (hi - lo)) * (W - m.l - m.r);
    const yh = (c) => (c / maxC) * (H - m.t - m.b);
    const fmt = opt.format || DL.price;
    const gap = 2, colW = (W - m.l - m.r) / bins;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Spread of the ${v.length.toLocaleString()} values">`;
    counts.forEach((c, k) => {
      const x0 = m.l + k * colW + gap / 2, w = Math.max(1, colW - gap), h = yh(c);
      const mid = lo + (k + 0.5) * bw;
      const above = DL.isNum(opt.marker) ? mid >= opt.marker : true;
      const pctTxt = ((c / v.length) * 100).toFixed(1);
      svg += `<rect x="${x0.toFixed(1)}" y="${(H - m.b - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(3, w / 2)}" fill="${above ? "var(--series-1)" : "#bcd3f2"}" data-tip="${DL.esc(`${fmt(lo + k * bw)} to ${fmt(lo + (k + 1) * bw)}: ${pctTxt}% of runs`)}"/>`;
    });
    svg += `<line class="base" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>`;
    niceTicks(lo, hi, W < 520 ? 4 : 6).filter((t) => x(t) > m.l + 10 && x(t) < W - m.r - 10).forEach((t) => { svg += `<text x="${x(t)}" y="${H - 8}" text-anchor="middle">${fmt(t).replace(/\.00$/, "")}</text>`; });
    if (DL.isNum(opt.marker)) {
      const mx = x(opt.marker);
      svg += `<line x1="${mx}" x2="${mx}" y1="${m.t - 22}" y2="${H - m.b}" stroke="var(--ink)" stroke-width="1.5"/>`;
      svg += `<text x="${mx + (mx > W * 0.75 ? -6 : 6)}" y="${m.t - 12}" text-anchor="${mx > W * 0.75 ? "end" : "start"}" style="fill:var(--ink);font-weight:600">${DL.esc(opt.markerLabel || "today")}</text>`;
    }
    svg += `</svg>`;
    el.innerHTML = `<div class="legend"><span><i class="box" style="background:var(--series-1)"></i>worth more than today's price</span><span><i class="box" style="background:#bcd3f2"></i>worth less</span>${off ? `<span>${((off / v.length) * 100).toFixed(0)}% of runs fall outside the chart</span>` : ""}</div><div class="chart">${svg}</div>`;
  };

  /* Horizontal bars in HTML. rows: [{label, value, text, color, tip}] */
  C.hbars = (el, opt) => {
    const rows = opt.rows.filter((r) => DL.isNum(r.value));
    if (!rows.length) { el.innerHTML = `<div class="empty">${DL.esc(opt.empty || "No data.")}</div>`; return; }
    const lo = Math.min(0, ...rows.map((r) => r.value)), hi = Math.max(0, ...rows.map((r) => r.value), opt.max || 0);
    const span = hi - lo || 1;
    const zero = ((0 - lo) / span) * 100;
    el.innerHTML = `<div class="hbars">` + rows.map((r) => {
      const w = (Math.abs(r.value) / span) * 100, left = r.value >= 0 ? zero : zero - w;
      return `<div class="hb" data-tip="${DL.esc(r.tip || r.label + ": " + (r.text || r.value))}">
        <div class="hb-l">${r.labelHtml || DL.esc(r.label)}</div>
        <div class="hb-track"><div class="hb-bar" style="left:${left.toFixed(2)}%;width:${Math.max(0.4, w).toFixed(2)}%;background:${r.color || "var(--series-1)"}"></div>${lo < 0 ? `<div class="hb-zero" style="left:${zero}%"></div>` : ""}</div>
        <div class="hb-v num">${DL.esc(r.text != null ? r.text : String(r.value))}</div></div>`;
    }).join("") + `</div>`;
  };

  /* Diverging color for -1..1 (red <-> gray <-> blue). */
  C.divColor = (v) => {
    const t = Math.max(-1, Math.min(1, v));
    const mix = (a, b, k) => Math.round(a + (b - a) * k);
    const mid = [239, 239, 239], pos = [23, 87, 172], neg = [220, 60, 61];
    const end = t >= 0 ? pos : neg, k = Math.pow(Math.abs(t), 0.85);
    return `rgb(${mix(mid[0], end[0], k)},${mix(mid[1], end[1], k)},${mix(mid[2], end[2], k)})`;
  };
})();
