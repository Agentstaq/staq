import { createRequire } from "node:module";
import { chromium, type Browser } from "playwright";
import { RULE_BOUNDS } from "@staq/core";

/**
 * Cards come from the handoff's render.cjs and card-template.html.
 * render.cjs is CommonJS, hence the require.
 */
const require = createRequire(import.meta.url);
const { renderCard } = require("../render.cjs") as {
  renderCard(browser: Browser, data: CardData, outPath?: string): Promise<Buffer>;
};

export interface CardData {
  pfpUrl: string;
  name: string;
  handle: string;
  passNo: number;
  saveRule: number;
  since: string;
  noteHtml: string;
  /** The blue tick next to the handle shows only when this is true. */
  verified: boolean;
}

/** STAQ's default rule, as the skill offers it. */
export const DEFAULT_SAVE_RULE = 10;

/**
 * The save rule someone asked for in their comment ("save 20%"), else 10.
 *
 * Only a rate STAQ would accept counts: inside the product's own bounds (1% to
 * 50% today, from @staq/core) and a whole percentage, which is all the card's
 * column holds. "100% based" or "save 2.5%" is not read as a rule, so the card
 * never shows a rate the product would refuse or one nobody asked for.
 */
export function saveRuleFrom(comment: string): number {
  for (const m of comment.matchAll(/(?<![\d.,])(\d{1,3})([.,]\d+)?\s*%/g)) {
    if (m[2]) continue;
    const bps = BigInt(m[1]!) * 100n;
    if (bps >= RULE_BOUNDS.minRateBps && bps <= RULE_BOUNDS.maxRateBps) return Number(m[1]);
  }
  return DEFAULT_SAVE_RULE;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "OCT '26", in UTC so the card never depends on the server's timezone. */
export function sinceLabel(date: Date): string {
  return `${MONTHS[date.getUTCMonth()]} '${String(date.getUTCFullYear() % 100).padStart(2, "0")}`;
}

/** The line under the headline, worded as on the reference card. */
export function noteHtml(saveRule: number): string {
  return `<b>Install STAQ in Bankr</b> to save ${saveRule}% of every trade into your own non-custodial Reserve, where it can earn yield on Morpho.`;
}

const DEFAULT_AVATAR = new URL("../assets/staq-logo-cream.jpg", import.meta.url);

/**
 * The profile picture as a data URL, fetched here rather than by the page, so a
 * missing or broken picture becomes the cream STAQ logo instead of the
 * browser's broken-image icon. Local file URLs (for `pnpm try`) pass through.
 */
export async function avatarSrc(url: string | undefined, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (url?.startsWith("file:")) return url;
  if (url) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      const type = res.headers.get("content-type") ?? "";
      if (res.ok && type.startsWith("image/")) {
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length > 0 && bytes.length < 5_000_000) return `data:${type};base64,${bytes.toString("base64")}`;
      }
    } catch {
      // Fall through to the default.
    }
  }
  const { readFile } = await import("node:fs/promises");
  return `data:image/jpeg;base64,${(await readFile(DEFAULT_AVATAR)).toString("base64")}`;
}

/**
 * One browser, kept between cards; a page per card.
 *
 * A browser that crashes, or fails to start, is replaced on the next card
 * rather than kept: holding on to a dead one would fail every card after it
 * until the process restarts.
 */
export function createRenderer(launch: () => Promise<Browser> = () => chromium.launch()) {
  let browser: Promise<Browser> | undefined;
  const start = () => {
    const launching = launch().then((b) => {
      b.on("disconnected", () => {
        if (browser === launching) browser = undefined;
      });
      return b;
    });
    launching.catch(() => {
      if (browser === launching) browser = undefined;
    });
    return launching;
  };
  return {
    async render(data: CardData, outPath?: string): Promise<Buffer> {
      browser ??= start();
      const b = await browser;
      try {
        return await renderCard(b, data, outPath);
      } catch (error) {
        // The handoff's renderCard leaves its page open when it throws. Cards
        // render one at a time, so whatever is still open belongs to this one.
        await Promise.all(b.contexts().map((context) => context.close().catch(() => {})));
        throw error;
      }
    },
    async close() {
      const open = browser;
      browser = undefined;
      // A browser that never started has nothing to close; shutdown goes on.
      if (open) await open.then((b) => b.close()).catch(() => {});
    },
  };
}

export type Renderer = ReturnType<typeof createRenderer>;
