import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { createRenderer, noteHtml, saveRuleFrom, sinceLabel } from "./card.mts";
import { createWriter, loadExamples, loadPrompt } from "./writer.mts";

/**
 * Make one card and reply locally, with no X account and no database:
 *
 *   pnpm try --handle basedkabeer --name "Kabeerdefi 👾" --comment "wen airdrop" --pass 21 --verified
 *
 * Uses Claude when ANTHROPIC_API_KEY is set, else the closest vetted example.
 */

const { values } = parseArgs({
  options: {
    handle: { type: "string", default: "basedkabeer" },
    name: { type: "string", default: "Kabeerdefi 👾" },
    comment: { type: "string", default: "based" },
    bio: { type: "string", default: "" },
    pfp: { type: "string" },
    pass: { type: "string", default: "21" },
    apy: { type: "string", default: process.env.XBOT_MORPHO_APY ?? "4%" },
    out: { type: "string", default: "out" },
    verified: { type: "boolean", default: false },
  },
});

const saveRule = saveRuleFrom(values.comment);
const writer = createWriter({
  system: await loadPrompt(values.apy),
  examples: await loadExamples(values.apy),
  model: process.env.XBOT_MODEL ?? "claude-opus-5-5",
  apy: values.apy,
  client: process.env.ANTHROPIC_API_KEY ? new Anthropic() : undefined,
});
const reply = await writer.write({ comment: values.comment, displayName: values.name, bio: values.bio, saveRule });

const renderer = createRenderer();
const png = await renderer.render({
  pfpUrl: values.pfp ?? pathToFileURL(resolve(import.meta.dirname, "..", "examples", "sample-pfp.jpg")).href,
  name: values.name,
  handle: values.handle,
  passNo: Number(values.pass),
  saveRule,
  since: sinceLabel(new Date()),
  noteHtml: noteHtml(saveRule),
  verified: values.verified,
});
await renderer.close();

await mkdir(values.out, { recursive: true });
const stem = join(values.out, `${values.pass.padStart(4, "0")}-${values.handle}`);
await writeFile(`${stem}.png`, png);
await writeFile(`${stem}.txt`, `@${values.handle}, ${reply.text}\n`);
console.log(JSON.stringify({ card: resolve(`${stem}.png`), reply: `@${values.handle}, ${reply.text}`, writer: reply.source, note: reply.note }, null, 2));
