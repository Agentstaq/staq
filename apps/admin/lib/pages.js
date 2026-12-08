const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export const NOTICES = {
  not_admin: { tone: "bad", title: "Not on the admin list", body: "This Google account can't open STAQ Admin. Ask an admin to add it, or use another account." },
  cancelled: { tone: "info", title: "Sign-in cancelled", body: "Nothing was shared. Sign in again when you're ready." },
  expired: { tone: "info", title: "That sign-in expired", body: "Sign-in links last ten minutes. Start again." },
  failed: { tone: "bad", title: "Sign-in didn't finish", body: "Google's answer couldn't be verified, so nothing was opened. Try again." },
  signed_out: { tone: "ok", title: "Signed out", body: "Your session on this browser has ended." },
};

const GOOGLE_MARK = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

const STYLE = `
:root{--cream:#FAF4E6;--card:#FFFDF7;--line:#E6DCC6;--ink:#08090B;--mute:#6B6558;--lime:#A4FF00;--limeink:#3D6B00;--red:#B42318;--green:#1A7F37}
@media (prefers-color-scheme:dark){:root{--cream:#0B0C0A;--card:#141612;--line:#2A2D25;--ink:#F4EFE2;--mute:#A29C8C;--limeink:#B8F53D;--red:#F97066;--green:#4ADE80}}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;display:grid;place-items:center;background:var(--cream);color:var(--ink);font:15px/1.5 "Inter Tight",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
.field{position:fixed;inset:0;display:flex;align-items:flex-end;justify-content:center;gap:10px;padding:0 4vw;opacity:.55;pointer-events:none;mask-image:linear-gradient(to top,#000 0%,transparent 70%)}
.field i{flex:1;max-width:36px;border-radius:6px 6px 0 0;background:linear-gradient(to top,var(--lime),transparent);transform-origin:bottom;animation:rise 6s ease-in-out infinite alternate}
@keyframes rise{from{transform:scaleY(.25)}to{transform:scaleY(1)}}
.card{position:relative;width:min(400px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:24px;padding:32px 28px 26px;box-shadow:0 24px 80px -24px rgba(8,9,11,.28);animation:enter .6s cubic-bezier(.2,.8,.2,1) both}
@keyframes enter{from{opacity:0;transform:translateY(14px) scale(.98)}to{opacity:1;transform:none}}
.mark{width:48px;height:48px;border-radius:14px;display:block}
h1{font-size:24px;line-height:1.2;letter-spacing:-.02em;margin:20px 0 6px;font-weight:650}
p{margin:0;color:var(--mute)}
.google{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;gap:10px;width:100%;margin-top:24px;padding:13px 16px;border-radius:14px;border:1px solid var(--line);background:#fff;color:#1F1F1F;font:600 15px/1 inherit;text-decoration:none;transition:transform .15s,box-shadow .2s,border-color .2s}
.google:hover{border-color:#B9B1A0;box-shadow:0 6px 20px -8px rgba(8,9,11,.3);transform:translateY(-1px)}
.google:active{transform:scale(.98)}
.google::after{content:"";position:absolute;inset:0;background:linear-gradient(105deg,transparent 35%,rgba(164,255,0,.35) 50%,transparent 65%);transform:translateX(-120%);animation:shine 3.2s 1s ease-in-out infinite}
@keyframes shine{0%,60%{transform:translateX(-120%)}100%{transform:translateX(120%)}}
.card::before{content:"";position:absolute;inset:-1px;border-radius:25px;padding:1px;background:conic-gradient(from var(--a,0deg),transparent 0 70%,var(--lime) 85%,transparent 100%);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;animation:orbit 6s linear infinite;pointer-events:none}
@property --a{syntax:"<angle>";inherits:false;initial-value:0deg}
@keyframes orbit{to{--a:360deg}}
.mark{animation:pop .7s .15s cubic-bezier(.2,1.6,.4,1) both}
@keyframes pop{from{transform:scale(.6) rotate(-8deg);opacity:0}to{transform:none;opacity:1}}
.google:focus-visible{outline:3px solid var(--lime);outline-offset:2px}
.notice{margin-top:18px;padding:12px 14px;border-radius:14px;border:1px solid var(--line);font-size:13.5px;animation:enter .5s .1s both}
.notice b{display:block;font-weight:600;margin-bottom:2px}
.notice.bad{border-color:color-mix(in srgb,var(--red) 35%,transparent);background:color-mix(in srgb,var(--red) 8%,transparent)}
.notice.bad b{color:var(--red)}
.notice.ok b{color:var(--green)}
.notice .who{display:inline-block;margin-top:6px;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12.5px;color:var(--ink)}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

const MARK = `<svg class="mark" viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#08090B"/><rect x="12" y="29" width="24" height="7" rx="2" fill="#A4FF00"/><rect x="15" y="20.5" width="18" height="7" rx="2" fill="#A4FF00" opacity=".75"/><rect x="18" y="12" width="12" height="7" rx="2" fill="#A4FF00" opacity=".5"/></svg>`;

function layout(title, body, status) {
  const bars = Array.from({ length: 22 }, (_, i) => `<i style="height:${20 + ((i * 37) % 55)}vh;animation-delay:-${(i * 0.73) % 6}s"></i>`).join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} · STAQ Admin</title><link rel="icon" href="data:,"><style>${STYLE}</style></head><body><div class="field" aria-hidden="true">${bars}</div><main class="card">${body}</main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export function signInPage({ notice, email, status = 401 }) {
  const known = notice && NOTICES[notice];
  const noticeHtml = known
    ? `<div class="notice ${known.tone}" role="status"><b>${escapeHtml(known.title)}</b>${escapeHtml(known.body)}${email ? `<br><span class="who">${escapeHtml(email)}</span>` : ""}</div>`
    : "";
  const action = notice === "not_admin" ? "Use another Google account" : "Continue with Google";
  return layout(
    "Sign in",
    `${MARK}<h1>STAQ Admin</h1><p>Sign in with a Google account on the admin list.</p>${noticeHtml}<a class="google" href="/auth/google">${GOOGLE_MARK}<span>${action}</span></a>`,
    status,
  );
}

export function notConfiguredPage(missing) {
  return layout(
    "Not configured",
    `${MARK}<h1>Sign-in isn't set up</h1><p>The admin site refuses to open until these are set on the Cloudflare Pages project:</p><div class="notice bad"><b>Missing</b>${missing.map(escapeHtml).join("<br>")}</div>`,
    503,
  );
}
