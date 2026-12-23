export const DAY = 86400;

export const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export function money(n, { compact = false } = {}) {
  if (n == null || Number.isNaN(n)) return "–";
  if (n === 0) return "$0";
  const abs = Math.abs(n);
  if (compact && abs >= 10000) return (n < 0 ? "-$" : "$") + new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(abs);
  if (abs < 1) return (n < 0 ? "-$" : "$") + abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: abs < 0.01 ? 6 : 4 });
  return (n < 0 ? "-$" : "$") + abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function axisMoney(n) {
  if (n === 0) return "$0";
  if (n >= 10000) return "$" + new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
  if (n >= 100) return "$" + Math.round(n).toLocaleString("en-US");
  return "$" + Number(n.toPrecision(3)).toLocaleString("en-US", { maximumFractionDigits: 6 });
}

export const count = (n) => (n == null ? "–" : Math.round(n).toLocaleString("en-US"));
export const pct = (n, digits = 2) => (n == null || Number.isNaN(n) ? "–" : `${(n * 100).toFixed(digits)}%`);

export const shortAddress = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function when(ts) {
  if (!ts) return "…";
  return new Date(ts * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const dayLabel = (ts) => new Date(ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function ago(ts) {
  if (!ts) return "";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < DAY) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / DAY)}d ago`;
}

export function signed(n, formatter = count) {
  if (n == null || Number.isNaN(n)) return "";
  if (n === 0) return "no change";
  return `${n > 0 ? "+" : "−"}${formatter(Math.abs(n))}`;
}

export function tinyMoney(n) {
  if (n == null || Number.isNaN(n)) return "–";
  return n !== 0 && Math.abs(n) < 0.01 ? `$${n.toLocaleString("en-US", { maximumSignificantDigits: 4, maximumFractionDigits: 20 })}` : money(n);
}

export const change24h = (n) => (n == null ? "24h change not given" : `${n > 0 ? "+" : ""}${n.toFixed(2)}% in 24h`);
