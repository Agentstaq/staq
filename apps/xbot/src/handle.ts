import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { cacheBankrWallet, claimPost, hasBankrWallet, issuePass, markRendered, markSeen, setStatus, unclaimPost, type Db } from "./db.ts";
import { avatarSrc, noteHtml, saveRuleFrom, sinceLabel, type Renderer } from "./card.ts";
import { largeAvatar, RateLimited, XError, type Mention, type X } from "./x.ts";
import type { Writer } from "./writer.ts";
import { writeDryRunPreview } from "./preview.ts";
import type { BankrWalletLookup } from "./bankr.ts";

export interface Deps {
  db: Db;
  writer: Writer;
  renderer: Renderer;
  /** Absent in a dry run: nothing is uploaded or posted. */
  x: X | undefined;
  outDir: string;
  log: (event: Record<string, unknown>) => void;
  /** The bot's own account, to tell its posts apart from other people's. */
  bot: { id: string; username: string };
  bankrLookup?: (username: string) => Promise<BankrWalletLookup>;
}

/**
 * One mention, start to finish: issue (or find) the account's pass, write the
 * reply, render the card, post both.
 *
 * Safe to run again for the same mention: the pass is issue-or-fetch, and an
 * account whose card is already posted is skipped. The mention is marked seen
 * only once it is fully handled, so a crash part way retries it. The one step
 * that is never repeated is the reply itself, once it may have gone out: see
 * `posting` in db.ts.
 */
export async function handleMention(
  deps: Deps,
  m: Mention
): Promise<"posted" | "dry_run" | "already_has_pass" | "post_uncertain"> {
  const { db, writer, renderer, x, outDir, log, bot, bankrLookup } = deps;

  const pass = await issuePass(db, {
    xUserId: m.author.id,
    handle: m.author.username,
    displayName: m.author.name,
    saveRule: saveRuleFrom(m.text),
    sourceTweet: m.id,
  });
  if (x && bankrLookup && !(await hasBankrWallet(db, m.author.id))) {
    const result = await bankrLookup(m.author.username);
    await cacheBankrWallet(db, m.author.id, m.author.username, result);
    log({ event: "bankr_wallet_lookup", handle: m.author.username, status: result.status });
  }
  if (pass.status === "posted") {
    await markSeen(db, m.id);
    log({ event: "skip", reason: "already_has_pass", tweet: m.id, passNo: pass.passNo });
    return "already_has_pass";
  }
  if (pass.status === "posting") {
    // A reply was sent for this account and X's answer was never recorded, so
    // it may be live. Posting again could put a second reply under the comment.
    await markSeen(db, m.id);
    log({ event: "skip", reason: "post_uncertain", tweet: m.id, passNo: pass.passNo, handle: m.author.username });
    return "post_uncertain";
  }

  const parent = m.parent && {
    text: m.parent.text,
    author: m.parent.authorUsername,
    ours: m.parent.authorId === bot.id,
    kind: m.parent.kind,
  };
  const reply = await writer.write({
    comment: m.text,
    displayName: m.author.name,
    saveRule: pass.saveRule,
    ...(parent ? { parent } : {}),
  });
  const text = `@${m.author.username}, ${reply.text}`;
  const avatar = await avatarSrc(largeAvatar(m.author.profileImageUrl));
  const png = await renderer.render({
    pfpUrl: avatar,
    name: m.author.name,
    handle: m.author.username,
    passNo: pass.passNo,
    saveRule: pass.saveRule,
    since: sinceLabel(pass.issuedAt),
    noteHtml: noteHtml(pass.saveRule),
    verified: m.author.verified,
  });
  await markRendered(db, m.author.id);

  const base = { tweet: m.id, passNo: pass.passNo, handle: m.author.username, writer: reply.source, ...(reply.model ? { model: reply.model } : {}), ...(reply.note ? { note: reply.note } : {}) };

  if (!x) {
    await mkdir(outDir, { recursive: true });
    const stem = join(outDir, `${String(pass.passNo).padStart(4, "0")}-${m.author.username}`);
    await writeFile(`${stem}.png`, png);
    await writeFile(`${stem}.txt`, `in reply to ${m.id}\n${text}\n`);
    await writeFile(
      `${stem}.json`,
      JSON.stringify({
        commentId: m.id, comment: m.text, name: m.author.name, handle: m.author.username, verified: m.author.verified,
        avatar, reply: text, card: `${basename(stem)}.png`, passNo: pass.passNo, writer: reply.source, bot: bot.username,
        ...(m.parent ? { parent: { name: m.parent.authorName, handle: m.parent.authorUsername, text: m.parent.text, ours: parent!.ours } } : {}),
        ...(reply.note ? { note: reply.note } : {}),
      })
    );
    const preview = await writeDryRunPreview(outDir);
    await markSeen(db, m.id);
    log({ event: "dry_run", ...base, file: `${stem}.png`, preview });
    return "dry_run";
  }

  const mediaId = await x.uploadImage(png);
  if (!(await claimPost(db, m.author.id))) {
    // Another bot claimed this reply after this one read the pass.
    await markSeen(db, m.id);
    log({ event: "skip", reason: "post_claimed", tweet: m.id, passNo: pass.passNo, handle: m.author.username });
    return "post_uncertain";
  }
  let replyId: string;
  try {
    replyId = await x.reply(text, m.id, mediaId);
  } catch (error) {
    // X refused the post (a 4xx, rate limit included), so nothing was posted
    // and a retry is safe. Anything else may have posted: a 5xx or a 408 can
    // come back for a reply X did create, and a dropped connection says
    // nothing either way. Those leave the pass `posting`, which is also where
    // a failure to record the refusal leaves it; the original error is the
    // one passed on.
    const refused =
      error instanceof RateLimited || (error instanceof XError && error.status >= 400 && error.status < 500 && error.status !== 408);
    if (refused) await unclaimPost(db, m.author.id).catch(() => {});
    throw error;
  }
  await setStatus(db, m.author.id, "posted", replyId);
  await markSeen(db, m.id);
  log({ event: "posted", ...base, reply: replyId });
  return "posted";
}
