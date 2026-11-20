import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * preview.html: each comment and the reply the bot made for it, laid out like
 * a thread, so a dry run can be read the way people will see it before posting
 * is switched on. Written next to the cards; open it in a browser.
 */

export interface Thread {
  commentId: string;
  comment: string;
  name: string;
  handle: string;
  verified: boolean;
  /** Any URL the browser can load, or a data URL. */
  avatar: string;
  reply: string;
  /** The card image, relative to the preview or absolute. */
  card: string;
  passNo: number;
  writer: string;
  note?: string;
  /** The post they replied to or quoted; STAQ's own when `ours`. */
  parent?: { name: string; handle: string; text: string; ours: boolean };
}

const STAQ_AVATAR = new URL("../assets/staq-logo.png", import.meta.url).href;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** X shows the @mentions a reply starts with as "Replying to", not as text. */
function splitMentions(text: string): { to: string[]; body: string } {
  const m = /^((?:@\w+\s+)+)/.exec(text);
  return m ? { to: m[1]!.trim().split(/\s+/), body: text.slice(m[1]!.length) } : { to: [], body: text };
}

const tick = `<svg class="tick" viewBox="0 0 24 24"><path fill="#1D9BF0" d="M12 1.5l2.6 1.9 3.2-.2 1 3.1 2.7 1.8-1 3.1 1 3.1-2.7 1.8-1 3.1-3.2-.2L12 22.5l-2.6-1.9-3.2.2-1-3.1-2.7-1.8 1-3.1-1-3.1 2.7-1.8 1-3.1 3.2.2z"/><path fill="#fff" d="M10.4 15.6l-3-3 1.3-1.3 1.7 1.7 4.6-4.6 1.3 1.3z"/></svg>`;

function parentPost(p: NonNullable<Thread["parent"]>): string {
  const body = splitMentions(p.text).body;
  return `
  <div class="post">
    ${p.ours ? `<img class="av" src="${STAQ_AVATAR}" alt="">` : `<div class="av blank"></div>`}
    <div class="main">
      <div class="who"><b>${esc(p.ours ? "STAQ" : p.name)}</b><span>@${esc(p.handle)}</span></div>
      <p>${esc(body)}</p>
    </div>
  </div>`;
}

function thread(t: Thread, bot: string): string {
  const c = splitMentions(t.comment);
  return `
<article>${t.parent ? parentPost(t.parent) : ""}
  <div class="post">
    <img class="av" src="${esc(t.avatar)}" alt="">
    <div class="main">
      <div class="who"><b>${esc(t.name)}</b>${t.verified ? tick : ""}<span>@${esc(t.handle)}</span></div>
      ${c.to.length ? `<div class="to">Replying to <a>${c.to.map(esc).join(" ")}</a></div>` : ""}
      <p>${esc(c.body)}</p>
    </div>
  </div>
  <div class="post reply">
    <img class="av" src="${STAQ_AVATAR}" alt="">
    <div class="main">
      <div class="who"><b>STAQ</b><span>@${esc(bot)}</span></div>
      <div class="to">Replying to <a>@${esc(t.handle)}</a></div>
      <p>${esc(t.reply)}</p>
      <img class="card" src="${esc(t.card)}" alt="Reserve Pass #${t.passNo}">
      <div class="meta">pass #${String(t.passNo).padStart(4, "0")} · ${t.reply.length} characters · written by ${esc(t.writer)}${t.note ? ` (${esc(t.note)})` : ""}</div>
    </div>
  </div>
</article>`;
}

export async function writePreview(dir: string, threads: Thread[], bot = "staq"): Promise<string> {
  const path = join(dir, "preview.html");
  const sorted = [...threads].sort((a, b) => a.passNo - b.passNo);
  await writeFile(
    path,
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>STAQ replies preview</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #000; color: #e7e9ea; font: 15px/1.4 -apple-system, "Segoe UI", Roboto, sans-serif; }
  header { max-width: 600px; margin: 0 auto; padding: 16px; border: 1px solid #2f3336; border-top: 0; }
  header h1 { margin: 0 0 4px; font-size: 20px; }
  header p { margin: 0; color: #71767b; }
  main { max-width: 600px; margin: 0 auto; border-left: 1px solid #2f3336; border-right: 1px solid #2f3336; }
  article { border-bottom: 1px solid #2f3336; padding: 12px 16px; }
  .post { display: flex; gap: 12px; position: relative; }
  .post + .post { margin-top: 4px; padding-top: 8px; }
  .post:not(:last-child)::after { content: ""; position: absolute; left: 19px; top: 46px; bottom: -14px; width: 2px; background: #333639; }
  .post + .post::after { top: 54px; }
  .blank { background: #2f3336; }
  .av { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; flex: none; background: #333; }
  .main { min-width: 0; flex: 1; }
  .who { display: flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; }
  .who span { color: #71767b; }
  .tick { width: 17px; height: 17px; }
  .to { color: #71767b; } .to a { color: #1d9bf0; }
  p { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .card { display: block; width: 100%; margin-top: 12px; border-radius: 16px; border: 1px solid #2f3336; }
  .meta { margin-top: 8px; padding: 6px 8px; border-radius: 6px; background: #16181c; color: #71767b; font-size: 12px; }
</style></head><body>
<header><h1>Replies preview</h1><p>${sorted.length} replies. The grey line under each is for you, not part of the post.</p></header>
<main>${sorted.map((t) => thread(t, bot)).join("")}</main>
</body></html>`
  );
  return path;
}

/** Rebuild the dry-run preview from the .json written next to each card. */
export async function writeDryRunPreview(dir: string): Promise<string> {
  const threads: Array<Thread & { bot?: string }> = [];
  for (const f of await readdir(dir)) {
    if (f.endsWith(".json")) threads.push(JSON.parse(await readFile(join(dir, f), "utf8")));
  }
  return writePreview(dir, threads, threads[0]?.bot);
}
