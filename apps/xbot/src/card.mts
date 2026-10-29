import { createRequire } from "node:module";
import { chromium, type Browser } from "playwright";

/**
 * Cards come from the handoff's render.js and card-template.html, unchanged.
 * render.js is CommonJS, hence the require.
 */
const require = createRequire(import.meta.url);
const { renderCard } = require("../render.js") as {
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

/**
 * The save rule someone asked for in their comment ("save 20%"), else 10.
 * Only whole percentages from 1 to 100 count.
 */
export function saveRuleFrom(comment: string): number {
  for (const m of comment.matchAll(/(\d{1,3})\s*%/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 100) return n;
  }
  return 10;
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

/** One browser for the life of the process; a page per card. */
export function createRenderer() {
  let browser: Promise<Browser> | undefined;
  return {
    async render(data: CardData, outPath?: string): Promise<Buffer> {
      browser ??= chromium.launch();
      return renderCard(await browser, data, outPath);
    },
    async close() {
      if (browser) await (await browser).close();
    },
  };
}

export type Renderer = ReturnType<typeof createRenderer>;
