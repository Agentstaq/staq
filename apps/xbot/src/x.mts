import type { XCredentials } from "./config.mts";
import { authorizationHeader } from "./oauth.mts";

/**
 * The three X API v2 calls the bot needs: read its mentions, upload a card,
 * reply with it. All signed as the bot's own account (OAuth 1.0a).
 */

export const X_API = "https://api.x.com/2";

export interface Author {
  id: string;
  username: string;
  name: string;
  description: string;
  profileImageUrl: string | undefined;
  verified: boolean;
}

/** The post a comment answers or quotes, for context. */
export interface Parent {
  id: string;
  text: string;
  authorId: string;
  authorUsername: string;
  authorName: string;
  /** "replied_to" or "quoted". */
  kind: string;
}

export interface Mention {
  id: string;
  text: string;
  author: Author;
  parent?: Parent;
  /**
   * "replied_to" or "quoted" when the mention answers or quotes a post, even
   * one X did not return. A reply whose parent is missing is still a reply.
   */
  refKind?: string;
  /**
   * Whose post a reply answers, from the reply itself, so it is known even
   * when X did not return the post. `username` is missing when X did not
   * return that account either.
   */
  inReplyTo?: { id: string; username: string | undefined };
}

/** A long post's full text lives in note_tweet; `text` is cut at 280 characters. */
const fullText = (t: any): string => t.note_tweet?.text ?? t.text;

/**
 * One page of the mentions response as Mentions. The post each one replies to
 * (or else quotes) comes in the same response, under includes.tweets, so the
 * context costs no extra request. A parent X did not return (deleted,
 * protected) is simply left out.
 */
export function parseMentions(body: any): Mention[] {
  const users = new Map<string, any>((body.includes?.users ?? []).map((u: any) => [u.id, u]));
  const tweets = new Map<string, any>((body.includes?.tweets ?? []).map((t: any) => [t.id, t]));
  const out: Mention[] = [];
  for (const t of body.data ?? []) {
    const u = users.get(t.author_id);
    if (!u) continue;
    const refs: any[] = t.referenced_tweets ?? [];
    const ref = refs.find((r) => r.type === "replied_to") ?? refs.find((r) => r.type === "quoted");
    const p = ref && tweets.get(ref.id);
    const pu = p && users.get(p.author_id);
    out.push({
      id: t.id,
      text: fullText(t),
      author: {
        id: u.id,
        username: u.username,
        name: u.name,
        description: u.description ?? "",
        profileImageUrl: u.profile_image_url,
        verified: isVerified(u),
      },
      ...(ref ? { refKind: ref.type } : {}),
      ...(t.in_reply_to_user_id
        ? { inReplyTo: { id: t.in_reply_to_user_id, username: users.get(t.in_reply_to_user_id)?.username } }
        : {}),
      ...(p
        ? {
            parent: {
              id: p.id,
              text: fullText(p),
              authorId: p.author_id,
              authorUsername: pu?.username ?? "unknown",
              authorName: pu?.name ?? "unknown",
              kind: ref.type,
            },
          }
        : {}),
    });
  }
  return out;
}

/** X said slow down. `resetAt` is when the window reopens. */
export class RateLimited extends Error {
  readonly resetAt: Date;
  constructor(resetAt: Date) {
    super(`rate limited until ${resetAt.toISOString()}`);
    this.resetAt = resetAt;
  }
}

export class XError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    // The body names the problem; it never carries our credentials.
    super(`X API ${status}: ${detail.slice(0, 300)}`);
    this.status = status;
  }
}

const MENTION_FIELDS = {
  expansions: "author_id,in_reply_to_user_id,referenced_tweets.id,referenced_tweets.id.author_id",
  "tweet.fields": "author_id,created_at,in_reply_to_user_id,referenced_tweets,note_tweet",
  "user.fields": "name,username,description,profile_image_url,verified,verified_type",
};

export function createX(creds: XCredentials, API: string = X_API) {
  /**
   * A paged read of mentions that was cut short, by a rate limit or by
   * `maxPages`: what was read so far and where to carry on. The next read
   * with the same `sinceId` picks it up, so a long backlog is read once, its
   * oldest mentions included, instead of being started over or skipped.
   */
  let unfinished: { sinceId: string | undefined; next: string | undefined; got: Mention[] } | undefined;

  async function call(method: string, url: string, body?: { json: unknown } | { form: FormData }) {
    const headers: Record<string, string> = { authorization: authorizationHeader(method, url, creds) };
    let payload: string | FormData | undefined;
    if (body && "json" in body) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body.json);
    } else if (body) {
      payload = body.form;
    }
    const res = await fetch(url, { method, headers, ...(payload === undefined ? {} : { body: payload }) });
    if (res.status === 429) {
      const reset = Number(res.headers.get("x-rate-limit-reset"));
      throw new RateLimited(new Date(Number.isFinite(reset) && reset > 0 ? reset * 1000 : Date.now() + 15 * 60_000));
    }
    const text = await res.text();
    if (!res.ok) throw new XError(res.status, text);
    return JSON.parse(text) as any;
  }

  /** One page of mentions, newest first as X serves them, and the token for the next. */
  async function mentionPage(userId: string, sinceId: string | undefined, token: string | undefined) {
    const q = new URLSearchParams({ max_results: "100", ...MENTION_FIELDS });
    if (sinceId) q.set("since_id", sinceId);
    if (token) q.set("pagination_token", token);
    const body = await call("GET", `${API}/users/${userId}/mentions?${q}`);
    return { mentions: parseMentions(body), next: body.meta?.next_token as string | undefined };
  }

  return {
    async me(): Promise<{ id: string; username: string }> {
      const { data } = await call("GET", `${API}/users/me`);
      return { id: data.id, username: data.username };
    },

    /**
     * Every mention newer than `sinceId`, oldest first, so pass numbers follow
     * the order people commented in.
     *
     * X pages newest first, so the oldest mentions are on the last page. A read
     * is only handed back once it reaches that page: one cut short by a rate
     * limit throws, and one longer than `maxPages` returns nothing yet, and in
     * both cases the next call with the same `sinceId` carries on where it
     * stopped. Handing back the newest pages early would move the cursor past
     * the older ones for good.
     */
    async mentions(userId: string, sinceId: string | undefined, maxPages = 5): Promise<Mention[]> {
      const resume = unfinished?.sinceId === sinceId ? unfinished : undefined;
      unfinished = undefined;
      const out: Mention[] = resume ? [...resume.got] : [];
      let next = resume?.next;
      for (let page = 0; page < maxPages; page++) {
        let read: { mentions: Mention[]; next: string | undefined };
        try {
          read = await mentionPage(userId, sinceId, next);
        } catch (error) {
          if (out.length > 0) unfinished = { sinceId, next, got: out };
          throw error;
        }
        out.push(...read.mentions);
        next = read.next;
        if (!next) return out.sort(byId);
      }
      unfinished = { sinceId, next, got: out };
      return [];
    },

    /**
     * One page of the newest mentions, oldest first, for a first start that
     * begins after them. Separate from `mentions`, so it never leaves a paged
     * read unfinished.
     */
    async recentMentions(userId: string): Promise<Mention[]> {
      return (await mentionPage(userId, undefined, undefined)).mentions.sort(byId);
    },

    async uploadImage(png: Buffer): Promise<string> {
      const form = new FormData();
      form.set("media", new Blob([new Uint8Array(png)], { type: "image/png" }), "card.png");
      form.set("media_category", "tweet_image");
      const { data } = await call("POST", `${API}/media/upload`, { form });
      return data.id;
    },

    async reply(text: string, inReplyTo: string, mediaId: string): Promise<string> {
      const { data } = await call("POST", `${API}/tweets`, {
        json: { text, reply: { in_reply_to_tweet_id: inReplyTo }, media: { media_ids: [mediaId] } },
      });
      return data.id;
    },
  };
}

export type X = ReturnType<typeof createX>;

const byId = (a: Mention, b: Mention) => compareIds(a.id, b.id);

/** Tweet IDs are decimal strings that grow over time. */
export function compareIds(a: string, b: string): number {
  return a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Any kind of X verification: Premium (blue), business or government. The
 * card shows the same blue tick for all of them.
 */
export function isVerified(user: { verified?: boolean; verified_type?: string }): boolean {
  return user.verified === true || (user.verified_type !== undefined && user.verified_type !== "none");
}

/** The 400x400 version of a profile picture, not the 48px default. */
export function largeAvatar(url: string | undefined): string | undefined {
  return url?.replace(/_normal(\.\w+)$/, "_400x400$1");
}
