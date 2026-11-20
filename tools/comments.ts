import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

export const BASELINE_PATH = "tools/comments-baseline.json";

export type Counts = Record<string, number>;

const OUT_OF_SCOPE: readonly RegExp[] = [
  /^contracts\/src\//,
  /^contracts\/lib\//,
  /^apps\/frontend\/site\//,
  /^apps\/xbot\/render\.cjs$/,
  /^apps\/xbot\/schema\.sql$/,
];

const SCRIPT = /\.(ts|mts|cts|js|mjs|cjs)$/;

const LINE_COMMENTS: readonly { readonly file: RegExp; readonly comment: RegExp }[] = [
  { file: /\.sql$/, comment: /^\s*--/ },
  { file: /\.sol$/, comment: /^\s*(\/\/|\/\*|\*)/ },
  { file: /(\.ya?ml|\.toml|\.py|\.sh|(^|\/)Dockerfile)$/, comment: /^\s*#/ },
];

const DIRECTIVES: readonly RegExp[] = [
  /^#!/,
  /^#\s*syntax=/,
  /^\/\/\s*@ts-expect-error\b/,
  /^\/\/\/\s*<reference\s/,
  /^\/\/\s*SPDX-License-Identifier:/,
];

const isDirective = (comment: string): boolean => DIRECTIVES.some((pattern) => pattern.test(comment.trim()));

export const inScope = (path: string): boolean =>
  !OUT_OF_SCOPE.some((pattern) => pattern.test(path)) &&
  (SCRIPT.test(path) || LINE_COMMENTS.some(({ file }) => file.test(path)));

export function commentLines(path: string, text: string): number[] {
  if (SCRIPT.test(path)) return scriptCommentLines(path, text);
  const format = LINE_COMMENTS.find(({ file }) => file.test(path));
  if (!format) return [];
  return text
    .split("\n")
    .flatMap((line, index) => (format.comment.test(line) && !isDirective(line) ? [index + 1] : []));
}

function scriptCommentLines(path: string, text: string): number[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const ranges = new Map<number, ts.CommentRange>();
  const collect = (node: ts.Node): void => {
    const around = [
      ...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.getEnd()) ?? []),
    ];
    for (const range of around) ranges.set(range.pos, range);
    node.getChildren(source).forEach(collect);
  };
  collect(source);

  const lines = new Set<number>();
  for (const range of ranges.values()) {
    if (isDirective(text.slice(range.pos, range.end))) continue;
    const first = source.getLineAndCharacterOfPosition(range.pos).line;
    const last = source.getLineAndCharacterOfPosition(range.end - 1).line;
    for (let line = first; line <= last; line++) lines.add(line + 1);
  }
  return [...lines].sort((a, b) => a - b);
}

export function withoutComments(path: string, text: string): string {
  if (SCRIPT.test(path)) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    return ts.createPrinter({ removeComments: true }).printFile(source);
  }
  const drop = new Set(commentLines(path, text));
  return text
    .split("\n")
    .filter((line, index) => !drop.has(index + 1) && line.trim() !== "")
    .map((line) => line.trimEnd())
    .join("\n");
}

export function compare(baseline: Counts, current: Counts): { added: string[]; dropped: string[] } {
  const added: string[] = [];
  const dropped: string[] = [];
  for (const path of [...new Set([...Object.keys(baseline), ...Object.keys(current)])].sort()) {
    const was = baseline[path] ?? 0;
    const now = current[path] ?? 0;
    if (now > was) added.push(`${path}: ${was} -> ${now}`);
    if (now < was) dropped.push(`${path}: ${was} -> ${now}`);
  }
  return { added, dropped };
}

const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8" });

function filesInScope(): string[] {
  return git("ls-files", "--cached", "--others", "--exclude-standard")
    .split("\n")
    .filter((path) => path !== "" && inScope(path) && existsSync(path));
}

export function countFiles(paths: readonly string[]): Counts {
  const counts: Counts = {};
  for (const path of [...paths].sort()) {
    const lines = commentLines(path, readFileSync(path, "utf8")).length;
    if (lines > 0) counts[path] = lines;
  }
  return counts;
}

const total = (counts: Counts): number => Object.values(counts).reduce((sum, lines) => sum + lines, 0);

function runs(lines: readonly number[]): string[] {
  const spans: [number, number][] = [];
  for (const line of lines) {
    const last = spans.at(-1);
    if (last && line === last[1] + 1) last[1] = line;
    else spans.push([line, line]);
  }
  return spans.map(([first, end]) => (first === end ? `${first}` : `${first}-${end}`));
}

function list(prefix: string): number {
  for (const path of filesInScope().filter((file) => file.startsWith(prefix))) {
    const lines = commentLines(path, readFileSync(path, "utf8"));
    if (lines.length > 0) console.log(`${path} (${lines.length}): ${runs(lines).join(", ")}`);
  }
  return 0;
}

function verifyUnchanged(ref: string): number {
  const changed = git("diff", "--name-only", ref, "--").split("\n").filter((path) => path !== "" && inScope(path));
  const altered = changed.filter((path) => {
    if (!existsSync(path)) return true;
    let before: string;
    try {
      before = git("show", `${ref}:${path}`);
    } catch {
      return true;
    }
    return withoutComments(path, before) !== withoutComments(path, readFileSync(path, "utf8"));
  });
  for (const path of altered) console.error(`code changed, not just comments: ${path}`);
  if (altered.length === 0) console.log(`${changed.length} files differ from ${ref} in comments only`);
  return altered.length === 0 ? 0 : 1;
}

function check(update: boolean): number {
  const baseline: Counts = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : {};
  const current = countFiles(filesInScope());
  const { added, dropped } = compare(baseline, current);

  if (added.length > 0) {
    console.error("Comments are banned (docs/adr/0001-no-comments.md). New comment lines:");
    for (const line of added) console.error(`  ${line}`);
    console.error("Say it in a name or a test. A decision worth keeping goes in an ADR under docs/adr.");
    return 1;
  }
  if (update) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`baseline: ${total(baseline)} -> ${total(current)} comment lines`);
    return 0;
  }
  if (dropped.length > 0) {
    console.error("Comments were removed. Lock that in with `pnpm comments --update`:");
    for (const line of dropped) console.error(`  ${line}`);
    return 1;
  }
  console.log(`${total(current)} comment lines in ${Object.keys(current).length} files, none added`);
  return 0;
}

function main(args: readonly string[]): number {
  const at = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index === -1 ? undefined : (args[index + 1] ?? "");
  };
  const listPrefix = at("--list");
  if (listPrefix !== undefined) return list(listPrefix);
  const ref = at("--verify-unchanged");
  if (ref !== undefined) return verifyUnchanged(ref || "master");
  return check(args.includes("--update"));
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
