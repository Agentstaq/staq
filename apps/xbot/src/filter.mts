import type { Mention } from "./x.mts";

/**
 * Which mentions get a pass. X counts a reply as a mention of everyone in the
 * thread, by putting their handles at the front of the reply. So being tagged
 * in a reply often means nothing more than having been in that thread once:
 * someone thanking a third account for a list of "early projects" that named
 * STAQ, or a bot answering another bot.
 *
 * A mention is answered when it is meant for STAQ:
 * - it is a post of its own or a quote, not a reply, and it names the bot;
 * - it replies to a post by the bot or by a home account (the team);
 * - or, replying anywhere else, its own words name STAQ or the Reserve,
 *   not only the handles X put in front.
 * An account on the skip list is never answered, whatever it wrote, and
 * neither is a home account: the team's passes (1-20) are handed out by hand.
 */

export interface Audience {
  bot: { id: string; username: string };
  /** Lowercase handles, no @. The team: replies in their threads are for STAQ, and they get no pass themselves. */
  home: ReadonlySet<string>;
  /** Lowercase handles, no @. Never answered. */
  skip: ReadonlySet<string>;
}

export type Verdict = { answer: true } | { answer: false; reason: "skip-list" | "team" | "only-tagged" };

/** "@a @b, hello @c" → "hello @c": the handles X put at the front of a reply. */
export function ownWords(text: string): string {
  return text.replace(/^(?:\s*@\w+[\s,]*)+/, "").trim();
}

export function shouldAnswer(m: Mention, a: Audience): Verdict {
  const author = m.author.username.toLowerCase();
  if (a.skip.has(author)) return { answer: false, reason: "skip-list" };
  // The team's passes are 1-20, handed out by hand.
  if (a.home.has(author)) return { answer: false, reason: "team" };

  // A reply whose parent X did not return (deleted, protected) is still a
  // reply. Whose post it answers comes from the reply itself; when even that
  // is unknown, its own words decide.
  const p = m.parent;
  if ((p?.kind ?? m.refKind) !== "replied_to") return { answer: true };
  const parentId = p?.authorId ?? m.inReplyTo?.id;
  const parentHandle = p?.authorUsername ?? m.inReplyTo?.username;
  if (parentId === a.bot.id || (parentHandle !== undefined && a.home.has(parentHandle.toLowerCase()))) {
    return { answer: true };
  }

  const names = new RegExp(`\\b(?:${escape(a.bot.username)}|staq|reserve)\\b`, "i");
  return names.test(ownWords(m.text)) ? { answer: true } : { answer: false, reason: "only-tagged" };
}

/** "@Foo, bar baz" or "foo bar" → {"foo", "bar", "baz"}. */
export function handleList(value: string): Set<string> {
  return new Set(
    value
      .split(/[\s,]+/)
      .map((h) => h.replace(/^@/, "").trim().toLowerCase())
      .filter(Boolean)
  );
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
