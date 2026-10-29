import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { issuePass, markSeen, setStatus, type Db } from "./db.mts";
import { avatarSrc, noteHtml, saveRuleFrom, sinceLabel, type Renderer } from "./card.mts";
import { largeAvatar, type Mention, type X } from "./x.mts";
import type { Writer } from "./writer.mts";

export interface Deps {
  db: Db;
  writer: Writer;
  renderer: Renderer;
  /** Absent in a dry run: nothing is uploaded or posted. */
  x: X | undefined;
  outDir: string;
  log: (event: Record<string, unknown>) => void;
}

/**
 * One mention, start to finish: issue (or find) the account's pass, write the
 * reply, render the card, post both.
 *
 * Safe to run again for the same mention: the pass is issue-or-fetch, and an
 * account whose card is already posted is skipped. The mention is marked seen
 * only once it is fully handled, so a crash part way retries it.
 */
export async function handleMention(deps: Deps, m: Mention): Promise<"posted" | "dry-run" | "already-has-pass"> {
  const { db, writer, renderer, x, outDir, log } = deps;

  const pass = await issuePass(db, {
    xUserId: m.author.id,
    handle: m.author.username,
    displayName: m.author.name,
    saveRule: saveRuleFrom(m.text),
    sourceTweet: m.id,
  });
  if (pass.status === "posted") {
    await markSeen(db, m.id);
    log({ event: "skip", reason: "already-has-pass", tweet: m.id, passNo: pass.passNo });
    return "already-has-pass";
  }

  const reply = await writer.write({ comment: m.text, displayName: m.author.name, bio: m.author.description });
  const text = `@${m.author.username}, ${reply.text}`;
  const png = await renderer.render({
    pfpUrl: await avatarSrc(largeAvatar(m.author.profileImageUrl)),
    name: m.author.name,
    handle: m.author.username,
    passNo: pass.passNo,
    saveRule: pass.saveRule,
    since: sinceLabel(pass.issuedAt),
    noteHtml: noteHtml(pass.saveRule),
    verified: m.author.verified,
  });
  await setStatus(db, m.author.id, "rendered");

  const base = { tweet: m.id, passNo: pass.passNo, handle: m.author.username, writer: reply.source, ...(reply.note ? { note: reply.note } : {}) };

  if (!x) {
    await mkdir(outDir, { recursive: true });
    const stem = join(outDir, `${String(pass.passNo).padStart(4, "0")}-${m.author.username}`);
    await writeFile(`${stem}.png`, png);
    await writeFile(`${stem}.txt`, `in reply to ${m.id}\n${text}\n`);
    await markSeen(db, m.id);
    log({ event: "dry-run", ...base, file: `${stem}.png` });
    return "dry-run";
  }

  const mediaId = await x.uploadImage(png);
  const replyId = await x.reply(text, m.id, mediaId);
  await setStatus(db, m.author.id, "posted", replyId);
  await markSeen(db, m.id);
  log({ event: "posted", ...base, reply: replyId });
  return "posted";
}
