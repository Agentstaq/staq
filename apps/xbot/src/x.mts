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

export function createX(creds: XCredentials, API: string = X_API) {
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

  return {
    async me(): Promise<{ id: string; username: string }> {
      const { data } = await call("GET", `${API}/users/me`);
      return { id: data.id, username: data.username };
    },

    /**
     * Mentions newer than `sinceId`, oldest first, so pass numbers follow the
     * order people commented in. Follows pages up to `maxPages`.
     */
    async mentions(userId: string, sinceId: string | undefined, maxPages = 5): Promise<Mention[]> {
      const out: Mention[] = [];
      let next: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const q = new URLSearchParams({
          max_results: "100",
          expansions: "author_id,referenced_tweets.id,referenced_tweets.id.author_id",
          "tweet.fields": "author_id,created_at,referenced_tweets,note_tweet",
          "user.fields": "name,username,description,profile_image_url,verified,verified_type",
        });
        if (sinceId) q.set("since_id", sinceId);
        if (next) q.set("pagination_token", next);
        const body = await call("GET", `${API}/users/${userId}/mentions?${q}`);
        out.push(...parseMentions(body));
        next = body.meta?.next_token;
        if (!next) break;
      }
      return out.sort((a, b) => compareIds(a.id, b.id));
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
