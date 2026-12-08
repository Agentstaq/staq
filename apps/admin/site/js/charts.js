import { esc } from "./format.js";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let tip;
function tooltip() {
  if (tip) return tip;
  tip = document.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  return tip;
}

export function showTip(x, y, title, rows) {
  const el = tooltip();
  el.replaceChildren();
  const head = document.createElement("div");
  head.className = "tip-title";
  head.textContent = title;
  el.appendChild(head);
  for (const row of rows) {
    const line = document.createElement("div");
    line.className = "tip-row";
    if (row.color) {
      const key = document.createElement("i");
      key.style.background = row.color;
      line.appendChild(key);
    }
    const value = document.createElement("b");
    value.textContent = row.value;
    line.appendChild(value);
    if (row.label) {
      const label = document.createElement("span");
      label.textContent = row.label;
      line.appendChild(label);
    }
    el.appendChild(line);
  }
  el.classList.add("on");
  const box = el.getBoundingClientRect();
  const left = Math.min(window.innerWidth - box.width - 8, Math.max(8, x + 14));
  const top = y - box.height - 12 < 8 ? y + 16 : y - box.height - 12;
  el.style.transform = `translate(${left}px, ${top}px)`;
}

export function hideTip() {
  tip?.classList.remove("on");
}

export function niceTicks(max, count = 4, integer = false) {
  if (!(max > 0)) return [0, 1];
  const raw = integer ? Math.max(1, max / count) : max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = (integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((m) => m * magnitude).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(Number(v.toPrecision(12)));
  if (ticks.at(-1) < max) ticks.push(Number((ticks.at(-1) + step).toPrecision(12)));
  return ticks;
}

const observers = new WeakMap();
function responsive(el, draw) {
  el.__draw = draw;
  if (observers.has(el)) return;
  let width = el.clientWidth;
  const observer = new ResizeObserver(() => {
    if (Math.abs(el.clientWidth - width) < 4) return;
    width = el.clientWidth;
    el.__draw(false);
  });
  observer.observe(el);
  observers.set(el, observer);
}

function frame(el, height) {
  const width = Math.max(280, el.clientWidth || 600);
  const pad = { top: 14, right: 16, bottom: 28, left: 56 };
  return { width, height, pad, plotW: width - pad.left - pad.right, plotH: height - pad.top - pad.bottom };
}

function yAxis(f, ticks, format) {
  const top = ticks.at(-1);
  return ticks
    .map((t) => {
      const y = f.pad.top + f.plotH - (t / top) * f.plotH;
      return `<line class="grid" x1="${f.pad.left}" x2="${f.width - f.pad.right}" y1="${y}" y2="${y}"/><text class="axis" x="${f.pad.left - 8}" y="${y + 4}" text-anchor="end">${esc(format(t))}</text>`;
    })
    .join("");
}

function xLabels(f, labels, xAt, all = false) {
  const n = labels.length;
  if (!n) return "";
  const room = Math.max(2, Math.floor(f.plotW / 84));
  const every = all ? 1 : Math.max(1, Math.ceil(n / room));
  const out = [];
  for (let i = 0; i < n; i += every) out.push(i);
  if (out.at(-1) !== n - 1 && (n - 1 - out.at(-1)) * (f.plotW / n) > 60) out.push(n - 1);
  return out.map((i) => `<text class="axis" x="${xAt(i)}" y="${f.height - 8}" text-anchor="middle">${esc(labels[i])}</text>`).join("");
}

let gradientId = 0;

function monotonePath(points) {
  const n = points.length;
  if (n < 3) return points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const dx = [];
  const slope = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1][0] - points[i][0]);
    slope.push((points[i + 1][1] - points[i][1]) / (dx[i] || 1));
  }
  const tangent = [slope[0]];
  for (let i = 1; i < n - 1; i++) tangent.push(slope[i - 1] * slope[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / slope[i - 1] + (dx[i] + 2 * dx[i - 1]) / slope[i]));
  tangent.push(slope[n - 2]);
  let d = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const h = dx[i] / 3;
    d += `C${(x0 + h).toFixed(1)},${(y0 + h * tangent[i]).toFixed(1)} ${(x1 - h).toFixed(1)},${(y1 - h * tangent[i + 1]).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

export function areaChart(el, spec, animate = true) {
  responsive(el, (again) => areaChart(el, spec, again));
  const { points, series, format, axisFormat = format, height = 260 } = spec;
  const f = frame(el, height);
  const max = Math.max(...points.flatMap((p) => series.map((s) => p.values[s.key] ?? 0)), 0);
  const ticks = niceTicks(max);
  const top = ticks.at(-1) || 1;
  const xAt = (i) => f.pad.left + (points.length < 2 ? f.plotW / 2 : (i / (points.length - 1)) * f.plotW);
  const yAt = (v) => f.pad.top + f.plotH - (v / top) * f.plotH;
  const base = f.pad.top + f.plotH;
  const motion = animate && !reducedMotion();
  const defs = [];
  const paths = series
    .map((s, si) => {
      const coords = points.map((p, i) => [xAt(i), yAt(p.values[s.key] ?? 0)]);
      if (!coords.length) return "";
      const line = monotonePath(coords);
      const area = `${line}L${coords.at(-1)[0].toFixed(1)},${base}L${coords[0][0].toFixed(1)},${base}Z`;
      const [ex, ey] = coords.at(-1);
      const id = `wash-${++gradientId}`;
      defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style="stop-color:${s.color};stop-opacity:.24"/><stop offset="70%" style="stop-color:${s.color};stop-opacity:.06"/><stop offset="100%" style="stop-color:${s.color};stop-opacity:0"/></linearGradient>`);
      const delay = si * 0.12;
      const comet = motion ? `<circle class="comet" r="4.5"><animateMotion dur="1.4s" begin="${delay}s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".22 .8 .25 1" path="${line}"/></circle>` : "";
      return `<g style="--c:${s.color};--d:${si * 120}ms"><path class="area${animate ? " anim" : ""}" d="${area}" fill="url(#${id})"/><path class="line${animate ? " anim" : ""}" d="${line}" pathLength="1"/>${comet}<circle class="ring" cx="${ex}" cy="${ey}" r="4"/><circle class="end${animate ? " anim" : ""}" cx="${ex}" cy="${ey}" r="4"/></g>`;
    })
    .join("");
  const last = points.at(-1);
  const endLabel =
    series.length === 1 && last
      ? `<text class="end-label${animate ? " anim" : ""}" x="${Math.min(xAt(points.length - 1), f.width - f.pad.right)}" y="${Math.max(12, yAt(last.values[series[0].key] ?? 0) - 12)}" text-anchor="end">${esc(format(last.values[series[0].key] ?? 0))}</text>`
      : "";
  const hoverDots = series.map((s) => `<circle class="hover-dot" style="--c:${s.color}" cx="0" cy="0" r="5"/>`).join("");
  el.innerHTML = `<svg viewBox="0 0 ${f.width} ${f.height}" width="${f.width}" height="${f.height}" role="img" aria-label="${esc(spec.label)}" tabindex="0"><defs>${defs.join("")}</defs>${yAxis(f, ticks, axisFormat)}${xLabels(f, points.map((p) => p.label), xAt)}${paths}${endLabel}<line class="cross" y1="${f.pad.top}" y2="${base}" x1="0" x2="0"/><g class="hover-dots">${hoverDots}</g><rect class="hit" x="${f.pad.left}" y="${f.pad.top}" width="${f.plotW}" height="${f.plotH}"/></svg>`;
  const svg = el.querySelector("svg");
  const cross = svg.querySelector(".cross");
  const dots = [...svg.querySelectorAll(".hover-dot")];
  let index = -1;
  const show = (i, clientX, clientY) => {
    if (!points.length) return;
    const fresh = index < 0;
    index = Math.max(0, Math.min(points.length - 1, i));
    const x = xAt(index);
    svg.classList.toggle("snap", fresh);
    cross.style.transform = `translateX(${x}px)`;
    dots.forEach((dot, si) => (dot.style.transform = `translate(${x}px, ${yAt(points[index].values[series[si].key] ?? 0)}px)`));
    svg.classList.add("hovering");
    const rect = svg.getBoundingClientRect();
    const scale = rect.width / f.width;
    showTip(clientX ?? rect.left + x * scale, clientY ?? rect.top + f.pad.top * scale + 20, points[index].tip || points[index].label, series.map((s) => ({ color: series.length > 1 ? s.color : null, value: format(points[index].values[s.key] ?? 0), label: series.length > 1 ? s.label : "" })));
  };
  const hide = () => {
    svg.classList.remove("hovering");
    index = -1;
    hideTip();
  };
  svg.addEventListener("pointermove", (event) => {
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * f.width;
    show(points.length < 2 ? 0 : Math.round(((x - f.pad.left) / f.plotW) * (points.length - 1)), event.clientX, event.clientY);
  });
  svg.addEventListener("pointerleave", hide);
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    show(index < 0 ? points.length - 1 : index + (event.key === "ArrowRight" ? 1 : -1));
  });
}

function barPath(x, y, w, h, r) {
  if (h <= 0) return "";
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function barChart(el, spec, animate = true) {
  responsive(el, (again) => barChart(el, spec, again));
  const { bars, series, format, axisFormat = format, height = 240, highlight } = spec;
  const f = frame(el, height);
  const totals = bars.map((b) => series.reduce((sum, s) => sum + (b.values[s.key] ?? 0), 0));
  const ticks = niceTicks(Math.max(...totals, 0), 4, spec.integer);
  const top = ticks.at(-1) || 1;
  const band = f.plotW / Math.max(1, bars.length);
  const width = Math.max(2, Math.min(24, band - 2));
  const xAt = (i) => f.pad.left + i * band + band / 2;
  const base = f.pad.top + f.plotH;
  const gap = series.length > 1 ? 2 : 0;
  const marks = bars
    .map((b, i) => {
      let y = base;
      const parts = series.map((s, si) => {
        const value = b.values[s.key] ?? 0;
        const h = (value / top) * f.plotH;
        if (h <= 0) return "";
        const isTop = series.slice(si + 1).every((next) => !(b.values[next.key] > 0));
        const segH = Math.max(isTop ? 1.5 : 0, h - (y < base ? gap : 0));
        y -= h;
        const d = isTop ? barPath(xAt(i) - width / 2, y, width, segH, 4) : `M${xAt(i) - width / 2},${y}h${width}v${segH}h${-width}Z`;
        return `<path style="--c:${s.color}" d="${d}"/>`;
      });
      const delay = animate ? Math.min(i * 14, 500) : 0;
      return `<g class="bar${highlight === i ? " now" : ""}${animate ? " anim" : ""}" style="--d:${delay}ms;transform-origin:${xAt(i)}px ${base}px">${parts.join("")}</g>`;
    })
    .join("");
  const hits = bars.map((b, i) => `<rect class="hit-bar" data-i="${i}" x="${f.pad.left + i * band}" y="${f.pad.top}" width="${band}" height="${f.plotH}" tabindex="-1"/>`).join("");
  el.innerHTML = `<svg viewBox="0 0 ${f.width} ${f.height}" width="${f.width}" height="${f.height}" role="img" aria-label="${esc(spec.label)}" tabindex="0">${yAxis(f, ticks, axisFormat)}${xLabels(f, bars.map((b) => b.label), xAt, spec.allLabels)}<line class="baseline" x1="${f.pad.left}" x2="${f.width - f.pad.right}" y1="${base}" y2="${base}"/>${marks}${hits}</svg>`;
  const svg = el.querySelector("svg");
  const groups = svg.querySelectorAll(".bar");
  let index = -1;
  const show = (i, clientX, clientY) => {
    index = Math.max(0, Math.min(bars.length - 1, i));
    groups.forEach((g, gi) => g.classList.toggle("lift", gi === index));
    svg.classList.add("hovering");
    const b = bars[index];
    const rect = svg.getBoundingClientRect();
    const scale = rect.width / f.width;
    const rows = series.map((s) => ({ color: series.length > 1 ? s.color : null, value: format(b.values[s.key] ?? 0), label: series.length > 1 ? s.label : "" }));
    if (b.extra) rows.push(...b.extra.map((text) => ({ value: text })));
    showTip(clientX ?? rect.left + xAt(index) * scale, clientY ?? rect.top + f.pad.top * scale + 20, b.tip || b.label, rows);
  };
  const hide = () => {
    svg.classList.remove("hovering");
    groups.forEach((g) => g.classList.remove("lift"));
    index = -1;
    hideTip();
  };
  svg.addEventListener("pointermove", (event) => {
    const hit = event.target.closest(".hit-bar");
    if (hit) show(Number(hit.dataset.i), event.clientX, event.clientY);
  });
  svg.addEventListener("pointerleave", hide);
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    show(index < 0 ? bars.length - 1 : index + (event.key === "ArrowRight" ? 1 : -1));
  });
}

export function sparkline(values, { width = 72, height = 26 } = {}) {
  if (values.length < 2) return "";
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 6) + 3, height - 4 - ((v - min) / span) * (height - 8)]);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const [lx, ly] = pts.at(-1);
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true"><path d="${d}" pathLength="1"/><circle cx="${lx}" cy="${ly}" r="3"/></svg>`;
}

export function segmentedBar(el, { parts, format, label }) {
  const labelled = el.classList.contains("tall");
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `${label}: ${parts.map((p) => `${p.label} ${format(p.value)} (${total ? Math.round((p.value / total) * 100) : 0}%)`).join(", ")}`);
  el.innerHTML = total
    ? parts
        .filter((p) => p.value > 0)
        .map((p) => {
          const share = p.value / total;
          return `<div class="seg-part" style="--c:${p.color};--w:${(share * 100).toFixed(3)}%" data-label="${esc(p.label)}" data-value="${esc(format(p.value))}" data-share="${Math.round(share * 100)}%" tabindex="0"><span>${labelled && share >= 0.12 ? `${Math.round(share * 100)}%` : ""}</span></div>`;
        })
        .join("")
    : `<div class="seg-empty">Nothing held yet</div>`;
  const show = (part, x, y) => showTip(x, y, part.dataset.label, [{ value: part.dataset.value, label: `${part.dataset.share} of the total` }]);
  el.onpointermove = (event) => {
    const part = event.target.closest(".seg-part");
    if (part) show(part, event.clientX, event.clientY);
  };
  el.onpointerleave = hideTip;
  el.onfocusin = (event) => {
    const rect = event.target.getBoundingClientRect();
    if (event.target.classList.contains("seg-part")) show(event.target, rect.left + rect.width / 2, rect.top);
  };
  el.onfocusout = hideTip;
}

export function heatmap(el, { grid, rows, columns, format, label }) {
  const max = Math.max(...grid.flat(), 0);
  const step = (v) => (v === 0 ? 0 : Math.max(1, Math.ceil((v / max) * 5)));
  el.setAttribute("aria-label", label);
  el.innerHTML = `<div class="heat-grid" style="--cols:${columns.length}"><span></span>${columns.map((c, i) => `<span class="heat-col">${i % 3 === 0 ? esc(c) : ""}</span>`).join("")}${grid
    .map((row, r) => `<span class="heat-row">${esc(rows[r])}</span>${row.map((v, c) => `<i class="heat-cell s${step(v)}" data-tip="${esc(`${rows[r]} ${columns[c]}`)}" data-value="${esc(format(v))}" tabindex="-1"></i>`).join("")}`)
    .join("")}</div>`;
  el.onpointermove = (event) => {
    const cell = event.target.closest(".heat-cell");
    if (!cell) return hideTip();
    showTip(event.clientX, event.clientY, cell.dataset.tip, [{ value: cell.dataset.value }]);
  };
  el.onpointerleave = hideTip;
}

const shown = new Map();
const DIGITS = "0123456789";

function buildTicker(el, chars) {
  el.innerHTML = chars
    .map((c) => (DIGITS.includes(c) ? `<span class="dg" aria-hidden="true"><span class="dg-s">${[...DIGITS].map((d) => `<span>${d}</span>`).join("")}</span></span>` : `<span class="ch" aria-hidden="true">${esc(c)}</span>`))
    .join("");
  return [...el.querySelectorAll(".dg-s")];
}

function setDigits(strips, digits, instant) {
  strips.forEach((strip, k) => {
    strip.classList.toggle("instant", instant);
    strip.style.transitionDelay = instant ? "0ms" : `${(strips.length - 1 - k) * 45}ms`;
    strip.style.transform = `translateY(${-Number(digits[k] ?? 0) * 10}%)`;
  });
}

export function countUp(el, value, format) {
  const text = format(value);
  const before = shown.get(el.id);
  shown.set(el.id, text);
  el.setAttribute("aria-label", text);
  el.dataset.value = String(value);
  if (reducedMotion() || !Number.isFinite(value)) {
    el.textContent = text;
    return;
  }
  const chars = [...text];
  const digits = chars.filter((c) => DIGITS.includes(c));
  const strips = buildTicker(el, chars);
  const previous = before && [...before].map((c) => (DIGITS.includes(c) ? "d" : c)).join("") === chars.map((c) => (DIGITS.includes(c) ? "d" : c)).join("") ? [...before].filter((c) => DIGITS.includes(c)) : null;
  if (before === text) {
    setDigits(strips, digits, true);
    return;
  }
  setDigits(strips, previous || digits.map(() => "0"), true);
  el.classList.toggle("bump", !!before);
  requestAnimationFrame(() => requestAnimationFrame(() => setDigits(strips, digits, false)));
}
