#!/usr/bin/env node
import * as fs from "fs";
import * as path from "path";
import { findConfig, findConfigsWithin, findSpecs } from "./files";
import { ciAnnotations, ciMarkdown, failsAt, runCi } from "./ci";
import { fixSource, unifiedDiff } from "./fix";
import * as Q from "./quarantine";
import { renderReport } from "./report";
import { RULES, scanFiles } from "./scan";
import { buildFirstLook, firstLookJson } from "./firstlook";
import { loadRun, runVerify, saveRun, totals } from "./verify";
import { hunt, type HuntReport } from "./race/hunt";
import { writeRepro } from "./race/repro";
import { playwrightCli } from "./race/runner";
import { shortKey } from "./race/key";
import { spawnSync } from "child_process";
import { findLeaks } from "./replay/redact";
import * as os from "os";
import { aiFix, providerFromEnv } from "./aifix";
import { verdict as statVerdict, verdictLine, failureUpperBound, sameConditions } from "./stats";
import { conditionsOf, signatures } from "./verify";
import { verifyJson } from "./summary";
import { analyzeHistory, appendHistory, entryFromRun, historyFile, historyMarkdown, loadHistory } from "./history";
import { checkProof, makeProof, proofMarkdown, sha256, type Proof } from "./proof";
import { CompareError, compareMarkdown, nextAction, runCompare } from "./compare";
import { compareHtml } from "./compareReport";

const HELP = `antei: find, fix and prove flaky Playwright tests

  antei init [dir]                   detect your Playwright setup, scan, print a scorecard
  antei audit [dir] [--name X] [--out file] [--no-offer] [--json]
                                     one-page Markdown first look for a team: top 5 fixes, counts,
                                     how sure antei is and what it can't see (code only, no tests run)
  antei scan [dir] [--json] [--experimental]
                                     sub-second static scan, no browser; --experimental adds rules that
                                     haven't passed evaluation yet (hand-rolled Promise sleeps)
  antei fix [dir] [--apply]          show safe fixes as a diff; --apply writes only provably safe ones
  antei fix <spec> --ai [--repeat 10] [--tries 3] [--apply] [--model name]
                                     optional: an LLM proposes a fix (your ANTHROPIC_API_KEY or OPENAI_API_KEY).
                                     antei tries its own safe fix first, rejects unsafe AI fixes (removed
                                     tests, new sleeps, retries, skips), confirms on fresh runs and saves
                                     the fix for review; --apply writes it only if the verdict is SUPPORTED
  antei verify <spec...> [-g "title"] [--repeat 10] [--workers 1] [--json] [--record] [--label before|after] [--project name] [--shadow] [--stress [ms]]
                                     run just these specs N times with retries off and save the result
                                     --shadow: fake risky requests (checkout, payment, delete, send...)
                                     so tests can hit real staging with nothing real happening
                                     --stress: hold every API call a random 0-1500 ms (or [ms]) so
                                     timing races fail in a few runs instead of hiding
                                     (--shadow and --stress need tests to import { test } from "@nancys6549/antei/test")
  antei race <spec> [-g "test title"] [--budget 60] [--workers 4] [--seed 1]
                                     hold every API response and release them in chosen orders to find
                                     the exact order that breaks the test ("fails when /api/cart arrives
                                     before /api/user"), then write a repro test that fails every time
  antei replay record <spec...>      run each test once against the real APIs and save their responses
                                     next to the spec (__recordings__/), with tokens, cookies, JWTs,
                                     API keys, emails and card numbers scrubbed before writing
  antei replay check [dir]           fail if any recording still contains a secret (for CI)
  antei verify <spec> --replay       burn in against the recordings, so flaky third-party APIs
                                     (payments, auth, rate limits) can't fail the test
  antei prove <spec...> [--repeat 10] [--no-race]
                                     the strict gate: burn in with retries 0 under --stress, then hunt
                                     for response-order races; writes .antei/proof.json, a receipt
                                     fingerprinted to the exact test code (HMAC-signed when
                                     ANTEI_SIGNING_KEY is set), plus proof.md for the PR
  antei prove --check                fail if the proof is stale (test edited), edited, or not proven
  antei ci [--base origin/main] [--fail-on high|medium|low|none]
                                     PR check: only issues on lines this branch added; writes a
                                     markdown summary (to the GitHub step summary on Actions)
  antei quarantine add "<test title>" --reason "..." [--owner name] [--days 14]
  antei quarantine list | remove "<test title>" | check
                                     park a flaky test with an owner and an end date; tests imported
                                     from "@nancys6549/antei/test" are skipped until then; \`check\` fails CI once
                                     an entry has expired, so parked tests can't be forgotten
  antei history [file or title] [--json] [--md pr-summary.md]
  antei compare <base> <spec...> [--head rev] [--repeat 20] [--workers 1] [-g "title"] [--record] [--json] [--md file] [--html file]
                [--max-minutes N] [--ci-cost-per-minute 0.008] [--fail-on-regression]
                                     run the specs on <base> (a temporary git worktree; your files are untouched) and on your
                                     working tree (or --head), same conditions, and compare per test
                                     every run recorded with verify --record (.antei/history.jsonl): pass
                                     rates with ranges, latest vs the last matching run, recurring failures
  antei report [--out flake-proof.html]
                                     self-contained before/after report from your verify runs
  antei ui [dir] [--port 4747] [--no-open]
                                     local workspace in your browser: project, audit findings with the
                                     source line, suggested fixes, saved runs with their verdict, history
                                     (127.0.0.1 only, read-only, nothing leaves your machine)
`;

const argv = process.argv.slice(2);
if (argv.includes("--experimental")) process.env.ANTEI_EXPERIMENTAL = "1";
const cmd = argv[0];
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
};
// Catch typos before anything runs: an ignored --repat 5 would silently run 10x and overwrite the saved result.
const KNOWN_FLAGS = ["ai", "apply", "base", "budget", "check", "days", "dry", "fail-on", "json", "label", "md", "model", "name", "no-offer",
  "no-race", "out", "owner", "project", "reason", "record", "repeat", "replay", "seed", "shadow", "stress", "strict", "tries", "workers",
  "experimental", "help", "version", "head", "fail-on-regression", "html", "max-minutes", "ci-cost-per-minute", "port", "no-open"];
function closest(word: string, words: string[]): string | null {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  let best: string | null = null, bestD = 3;
  for (const w of words) { const x = dist(word, w); if (x < bestD) { bestD = x; best = w; } }
  return best;
}
export function checkArgs(args: string[]): string | null {
  for (const a of args.slice(1)) {
    if (!a.startsWith("--")) continue;
    const name = a.slice(2).split("=")[0];
    if (!KNOWN_FLAGS.includes(name)) {
      const near = closest(name, KNOWN_FLAGS);
      return `unknown option --${name}${near ? `. Did you mean --${near}?` : ""}\n  nothing was run. See all options: antei --help`;
    }
  }
  const int = (name: string, min: number) => {
    const i = args.indexOf(`--${name}`);
    if (i < 0) return null;
    const v = args[i + 1];
    if (v === undefined || v.startsWith("--") || !/^\d+$/.test(v) || Number(v) < min)
      return `--${name} needs a whole number${min > 0 ? ` of at least ${min}` : ""}, got ${v === undefined || v.startsWith("--") ? "nothing" : `"${v}"`}\n  nothing was run.`;
    return null;
  };
  for (const [n, min] of [["repeat", 1], ["workers", 1], ["tries", 1], ["budget", 1], ["days", 1], ["seed", 0], ["max-minutes", 1], ["port", 0]] as const) {
    const err = int(n, min); if (err) return err;
  }
  const g = args.indexOf("-g");
  if (g >= 0 && (!args[g + 1] || args[g + 1].startsWith("-"))) return `-g needs a test title to match, e.g. -g "checkout"\n  nothing was run.`;
  {
    const i = args.indexOf("--ci-cost-per-minute");
    if (i >= 0 && !(/^\d*\.?\d+$/.test(args[i + 1] || ""))) return `--ci-cost-per-minute needs a price per minute, e.g. 0.008\n  nothing was run.`;
  }
  for (const n of ["out", "md", "label", "project", "base", "name", "reason", "owner", "model", "head", "html"]) {
    const i = args.indexOf(`--${n}`);
    if (i >= 0 && (!args[i + 1] || args[i + 1].startsWith("--"))) return `--${n} needs a value\n  nothing was run.`;
  }
  return null;
}
{
  const err = argv[0] && !argv[0].startsWith("-") ? checkArgs(argv) : null;
  if (err) { console.error(`antei ${argv[0]}: ${err}`); process.exit(2); }
}

/** Write a file the user asked for, or explain why it can't be written (no stack trace). */
function writeOut(file: string, content: string, flagName = "out") {
  try { fs.writeFileSync(file, content); }
  catch (e: any) {
    const dir = path.dirname(path.resolve(file));
    const why = e.code === "ENOENT" ? `the folder ${dir} doesn't exist` : e.code === "EACCES" || e.code === "EPERM" ? `no permission to write in ${dir}` : e.code === "EISDIR" ? `${file} is a folder` : String(e.message || e);
    console.error(`antei: can't write ${file}: ${why}\n  pick another path, e.g. --${flagName} ./${path.basename(file) || "report.md"}`);
    process.exit(2);
  }
}

function doUi() {
  const dir = positional[0] || ".";
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { console.error(`antei ui: not a folder: ${dir}`); process.exit(2); }
  const i = argv.indexOf("--port");
  const port = i >= 0 ? Number(argv[i + 1]) : 4747;
  const version = (() => { try { return require("../package.json").version; } catch { return undefined; } })();
  const { startUi } = require("./ui/server") as typeof import("./ui/server");
  startUi({ cwd: dir, port, open: !flag("no-open"), version }).catch((e: any) => {
    console.error(e?.code === "EADDRINUSE" ? `antei ui: port ${port} is busy. Try --port ${port + 1}` : `antei ui: ${e?.message || e}`);
    process.exit(2);
  });
}

const positional = (() => {
  const out: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { if (["repeat", "label", "out", "project", "base", "fail-on", "reason", "owner", "days", "budget", "workers", "seed", "tries", "model", "name", "md", "head", "html", "max-minutes", "ci-cost-per-minute", "port"].includes(argv[i].slice(2))) i++; continue; }
    if (argv[i] === "-g") { i++; continue; }
    out.push(argv[i]);
  }
  return out;
})();

const c = { red: "\x1b[31m", yel: "\x1b[33m", grn: "\x1b[32m", dim: "\x1b[2m", b: "\x1b[1m", r: "\x1b[0m" };
const sevColor = { high: c.red, medium: c.yel, low: c.dim };

function doScan(dir: string, json: boolean, brief = false) {
  if (!fs.existsSync(dir)) { console.error(`antei: not found: ${dir}`); process.exit(2); }
  const specs = findSpecs(dir);
  const config = findConfig(fs.statSync(dir).isFile() ? path.dirname(dir) : dir);
  const configs = [...new Set([...(config ? [config] : []), ...findConfigsWithin(fs.statSync(dir).isFile() ? path.dirname(dir) : dir)].map((p) => path.resolve(p)))];
  const res = scanFiles(specs, configs);
  if (json) { console.log(JSON.stringify({ ...res, config: res.config, configFile: config }, null, 2)); return res; }
  const all = [...res.files.flatMap((f) => f.findings), ...res.config];
  const shown = all.filter((x) => !x.intentional);
  const line = (f: typeof all[number]) => console.log(`${sevColor[f.severity]}${f.severity.padEnd(6)}${c.r} ${path.relative(process.cwd(), f.file)}:${f.line}  ${c.b}${RULES[f.rule].title}${c.r}  ${c.dim}${f.message}${c.r}`);
  if (brief) {
    // first run: what kinds of problems, how many, and one example of each; the full list is `antei scan`
    const byRule = new Map<string, typeof all>();
    for (const f of shown) byRule.set(f.rule, [...(byRule.get(f.rule) || []), f]);
    for (const [rule, fs] of [...byRule.entries()].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`${sevColor[fs[0].severity]}${String(fs.length).padStart(4)}${c.r}  ${c.b}${RULES[rule as keyof typeof RULES].title}${c.r}  ${c.dim}e.g. ${path.relative(process.cwd(), fs[0].file)}:${fs[0].line}${c.r}`);
    }
    if (shown.length) console.log(`${c.dim}full list with explanations: antei scan ${dir}${c.r}`);
  } else for (const f of shown) line(f);
  const counted = all.filter((x) => !x.intentional);
  const intentional = all.length - counted.length;
  const risky = res.files.filter((f) => f.score > 0).sort((a, b) => b.score - a.score);
  console.log(`\n${c.b}${specs.length} spec file(s) scanned in ${res.ms} ms${c.r}, no browser launched`);
  console.log(`${counted.length} issue(s): ${counted.filter((f) => f.severity === "high").length} high, ${counted.filter((f) => f.severity === "medium").length} medium, ${counted.filter((f) => f.severity === "low").length} low` +
    (intentional ? `  ${c.dim}(${intentional} deliberate one(s) left alone, e.g. a sleep before a "should NOT happen" check)${c.r}` : ""));
  if (risky.length) {
    console.log(`\nMost flake-prone files (risk 0-100):`);
    for (const f of risky.slice(0, 5)) console.log(`  ${String(f.score).padStart(3)}  ${path.relative(process.cwd(), f.file)}`);
  }
  const fixable = counted.filter((f) => f.fixable).length;
  if (fixable) console.log(`\n${c.grn}${fixable} safe auto-fix(es) available:${c.r} antei fix ${dir} --apply`);
  return res;
}

function doFix(dir: string, apply: boolean) {
  const specs = findSpecs(dir);
  let changedFiles = 0, appliedCount = 0, suggestionCount = 0;
  for (const file of specs) {
    const code = fs.readFileSync(file, "utf8");
    const fx = fixSource(code, file);
    const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");
    if (fx.applied.length) {
      changedFiles++; appliedCount += fx.applied.length;
      console.log(unifiedDiff(fx.original, fx.fixed, rel) + "\n");
      if (apply) fs.writeFileSync(file, fx.fixed);
    }
    for (const s of fx.suggestions) {
      suggestionCount++;
      console.log(`${c.yel}suggestion${c.r} ${rel}:${s.finding.line}  ${RULES[s.finding.rule].title}\n  ${c.dim}${s.finding.snippet}${c.r}\n  ${s.suggestion.replace(/\n/g, "\n  ")}\n`);
    }
  }
  console.log(`${appliedCount} safe fix(es) in ${changedFiles} file(s)` + (apply ? ` ${c.grn}written${c.r}` : ` ${c.dim}(dry run: add --apply to write them)${c.r}`) +
    `, ${suggestionCount} suggestion(s) to do by hand`);
}

function doVerify() {
  const specs = positional;
  if (!specs.length) { console.error("antei verify: give at least one spec file"); process.exit(2); }
  const config = findConfig(path.dirname(path.resolve(specs[0])));
  const cwd = config ? path.dirname(config) : process.cwd();
  const repeat = Number(opt("repeat", "10"));
  const label = opt("label", loadRun(cwd, "before") ? "after" : "before")!;
  const rel = specs.map((s) => path.relative(cwd, path.resolve(s)).replace(/\\/g, "/"));
  const missing = specs.filter((s) => !/^\d+$/.test(s) && !fs.existsSync(path.resolve(s.replace(/:\d+$/, ""))));
  if (missing.length) {
    console.error(`antei verify: not found: ${missing.join(", ")}\n  paths are relative to the folder you run antei in (${process.cwd()})`);
    process.exit(2);
  }
  if (!playwrightInstalled(cwd)) {
    console.error(`antei verify: @playwright/test isn't installed in ${cwd}\n  install it first: npm i -D @playwright/test && npx playwright install chromium`);
    process.exit(2);
  }
  (flag("json") ? console.error : console.log)(`running ${rel.filter((r) => !/^\d+$/.test(r)).join(", ")} ${repeat}x with retries 0, ${opt("workers", "1")} worker(s) (label: ${label})${flag("stress") ? ", stress on" : ""}${flag("shadow") ? ", shadow on" : ""}...`);
  const stressArg = opt("stress");
  const stress = flag("stress") ? (stressArg && /^\d+$/.test(stressArg) ? Number(stressArg) : 1500) : 0;
  const replayOut = flag("replay") ? fs.mkdtempSync(path.join(os.tmpdir(), "antei-replay-")) : undefined;
  const workers = Number(opt("workers", "1"));
  let run: ReturnType<typeof runVerify>;
  try {
    const gi = argv.indexOf("-g");
    const extra = gi >= 0 ? ["--grep", argv[gi + 1]] : [];
    run = runVerify({ cwd, specs: rel.filter((r) => !/^\d+$/.test(r)), repeat, label, project: opt("project"), workers, shadow: flag("shadow"), stress, replay: flag("replay"), replayOut, extra });
  } catch (e: any) {
    if (e && e.interrupted) { console.error("antei verify: interrupted, nothing was saved or recorded"); process.exit(130); }
    // Playwright stopped before writing results: a bad --project, a broken config, a syntax error...
    const msg = String(e.message || e).replace(/^Playwright produced no JSON report\.\n?/, "").replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").filter((l) => l.trim() && !/^\s*at /.test(l)).slice(0, 6).map((l) => "  " + l.trim()).join("\n");
    console.error(`${c.red}${c.b}Playwright stopped before running any test${c.r}, so nothing was saved:\n${msg || "  (no error output)"}`);
    process.exit(2);
  }
  const t = totals(run);
  if (t.runs === 0) {
    // nothing ran: saving this as "before" would make the next comparison meaningless
    console.error(`${c.red}${c.b}no test ran${c.r}, so nothing was saved.`);
    for (const e of (run.loadErrors || []).slice(0, 3)) console.error(`  Playwright: ${e}`);
    console.error(`  check the spec path, --project name, test.skip / test.only, and that the file imports from "@playwright/test"`);
    process.exit(2);
  }
  const file = saveRun(cwd, run);
  if (flag("record")) {
    const version = (() => { try { return require("../package.json").version; } catch { return undefined; } })();
    const h = appendHistory(cwd, entryFromRun(run, cwd, version));
    (flag("json") ? console.error : console.log)(`${c.dim}recorded in ${path.relative(process.cwd(), h)} (see: antei history)${c.r}`);
  }
  if (flag("json")) {
    const prior = label === "after" ? loadRun(cwd, "before") : null;
    process.stdout.write(JSON.stringify(verifyJson(run, prior), null, 2) + "\n");
    return;
  }
  const color = t.failed === 0 ? c.grn : c.red;
  console.log(`\n${color}${c.b}${t.passed}/${t.runs} runs passed${c.r}  ${t.flaky} flaky, ${t.broken} always failing, ${(run.durationMs / 1000).toFixed(1)}s`);
  for (const ts of run.tests.filter((x) => x.failed)) {
    console.log(`  ${ts.passed}/${ts.runs}  ${ts.title}  ${c.dim}${ts.errors[0]?.bucket}: ${ts.errors[0]?.evidence}${c.r}`);
  }
  const sigs = signatures(run.tests);
  if (sigs.length > 1) {
    console.log(`\n${c.b}${sigs.length} different failures${c.r} ${c.dim}(only one may be the flake you're after; compare the one you care about):${c.r}`);
    for (const g of sigs.slice(0, 6)) console.log(`  ${String(g.count).padStart(3)}x  ${g.signature}  ${c.dim}(${g.tests.length} test${g.tests.length > 1 ? "s" : ""})${c.r}`);
  }
  if (run.shadow) {
    console.log(`\n${c.b}shadow mode:${c.r} ${run.shadow.faked} risky request(s) faked in ${run.shadow.testsWithFakes} run(s); those never reached your server (other requests went through: see the README for what shadow mode does not cover)`);
    for (const [ep, n] of Object.entries(run.shadow.byEndpoint).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${String(n).padStart(4)}x  ${ep}`);
    if (run.shadow.faked === 0) console.log(`  ${c.dim}nothing faked: do your specs import { test } from "@nancys6549/antei/shadow"?${c.r}`);
  }
  if (run.replay) {
    console.log(`\n${c.b}replay:${c.r} ${run.replay.served} API response(s) served from recordings`);
    if (run.replay.missingRecordings.length) console.log(`  ${c.yel}no recording for: ${run.replay.missingRecordings.join(", ")}. Run \`antei replay record <spec>\` first.${c.r}`);
    if (run.replay.misses.length) console.log(`  ${c.dim}not in the recording (went to the network): ${run.replay.misses.slice(0, 5).join(", ")}${c.r}`);
  }
  console.log(`${c.dim}saved ${path.relative(process.cwd(), file)}${c.r}`);
  const prior = label === "after" ? loadRun(cwd, "before") : null;
  if (prior) {
    const tb = totals(prior);
    const v = statVerdict({ passed: tb.passed, runs: tb.runs }, { passed: t.passed, runs: t.runs }, conditionsOf(prior), conditionsOf(run));
    const col = v.verdict === "SUPPORTED" ? c.grn : v.verdict === "REJECTED" ? c.red : c.yel;
    const mismatch = sameConditions(conditionsOf(prior), conditionsOf(run));
    if (mismatch && flag("record")) {
      // the saved "before" was made differently; history compares each run with the last matching one
      console.log(`\n${c.dim}not compared with the saved "before" (${mismatch}). Recorded runs are compared under matching conditions: antei history${c.r}`);
    } else console.log(`\n${col}${c.b}${v.verdict}${c.r} ${verdictLine(v).slice(v.verdict.length + 2)}`);
    const sigBefore = signatures(prior.tests).map((g) => g.signature), sigAfter = signatures(run.tests);
    const fresh = sigAfter.filter((g) => !sigBefore.includes(g.signature));
    const gone = sigBefore.filter((sg) => !sigAfter.some((g) => g.signature === sg));
    if (gone.length) console.log(`${c.grn}gone after the change:${c.r} ${gone.join("; ").slice(0, 300)}`);
    if (fresh.length) console.log(`${c.yel}failing after, but not before (a different problem, not your fix?):${c.r} ${fresh.map((g) => `${g.count}x ${g.signature}`).join("; ").slice(0, 300)}`);
  } else if (t.failed === 0 && t.runs) {
    console.log(`${c.dim}0 failures in ${t.runs} runs: the failure rate is likely below ${Math.round(failureUpperBound(t.runs) * 100)}%, not zero${c.r}`);
    if (workers === 1) console.log(`${c.dim}some flakes only show up with tests running in parallel: try --workers <your CI's worker count> before concluding${c.r}`);
  }
  if (stress) console.log(`${c.dim}note: on 4 real-app flaky tests, --stress didn't reproduce the original failure more often than plain reruns and took up to 4x longer. It helps when a test depends on how fast API calls answer.${c.r}`);
  console.log(label === "before" ? `\nnext: fix the test, then \`antei verify ${specs.join(" ")}\` again (saved as "after"), then \`antei report\`` : `\nnext: antei report`);
}

function playwrightInstalled(cwd: string): boolean {
  try { require.resolve("@playwright/test/package.json", { paths: [cwd] }); return true; } catch { return false; }
}

const NO_SPECS = (dir: string) => `no Playwright spec files found in ${dir} (antei looks for *.spec.*, *.test.* and *.e2e.* files that import @playwright/test).\n  run it in your tests folder, for example: antei init e2e`;

function listTitles(cwd: string, file: string): string[] {
  const r = spawnSync(process.execPath, [playwrightCli(cwd), "test", file, "--list", "--reporter", "json"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const found: string[] = [];
  const walk = (s: any) => { for (const sp of s.specs ?? []) found.push(sp.title); for (const sub of s.suites ?? []) walk(sub); };
  try { for (const s of JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))).suites ?? []) walk(s); } catch {}
  return [...new Set(found)];
}

async function doProve() {
  const config0 = findConfig(process.cwd());
  if (flag("check")) {
    const cwd = config0 ? path.dirname(config0) : process.cwd();
    const f = path.join(cwd, ".antei", "proof.json");
    if (!fs.existsSync(f)) { console.error(`${c.red}no proof yet${c.r}: run \`antei prove <spec>\``); process.exit(1); }
    const p: Proof = JSON.parse(fs.readFileSync(f, "utf8"));
    const r = checkProof(p, cwd);
    if (p.verdict !== "flake-proof") r.problems.unshift(`the proof says "not proven": ${p.reasons.join("; ")}`);
    if (r.problems.length) { for (const x of r.problems) console.log(`${c.red}✗${c.r} ${x}`); process.exit(1); }
    console.log(`${c.grn}✓${c.r} proof ${p.id} is valid${p.signed ? " and signed" : " (unsigned fingerprint)"}: ${p.burnIn.passed}/${p.burnIn.runs} runs, ${p.races.length} test(s) race-checked, tests unchanged since ${p.when.slice(0, 16).replace("T", " ")}`);
    return;
  }
  const specs = positional;
  if (!specs.length) { console.error("usage: antei prove <spec...> [--repeat 10] [--no-race]   |   antei prove --check"); process.exit(2); }
  const config = findConfig(path.dirname(path.resolve(specs[0])));
  const cwd = config ? path.dirname(config) : process.cwd();
  const rel = specs.map((s) => path.relative(cwd, path.resolve(s)).replace(/\\/g, "/"));
  const repeat = Number(opt("repeat", "10"));
  const stressMs = 1500;
  console.log(`${c.b}1/2 burn-in:${c.r} ${rel.join(", ")} ${repeat}x, retries 0, every API call slowed up to ${stressMs} ms...`);
  const replayOut = flag("replay") ? fs.mkdtempSync(path.join(os.tmpdir(), "antei-replay-")) : undefined;
  const run = runVerify({ cwd, specs: rel, repeat, label: "proof", stress: stressMs, replay: flag("replay"), replayOut });
  saveRun(cwd, run);
  const t = totals(run);
  console.log(`   ${t.failed ? c.red : c.grn}${t.passed}/${t.runs} runs passed${c.r}`);
  const races: Proof["races"] = [];
  if (!flag("no-race")) {
    console.log(`${c.b}2/2 race hunt:${c.r} trying response orders on every test...`);
    const reports = loadRaces(cwd);
    for (const file of rel) for (const title of listTitles(cwd, file)) {
      const r = await hunt({ file, title, cwd, budget: 30, workers: 4, seed: 1 });
      const rule = r.verdict === "race-found" ? r.rules.map(([a, b]) => `${shortKey(a)} before ${shortKey(b)}`).join(" and ") : undefined;
      races.push({ test: title, verdict: r.verdict, ...(rule ? { rule } : {}) });
      console.log(`   ${r.verdict === "race-found" ? `${c.red}race${c.r} ${title}: fails when ${rule}` : r.verdict === "fails-without-reordering" ? `${c.red}fails${c.r} ${title} (in normal order too)` : `${c.grn}no race${c.r} ${title} (${r.explored ? `${r.explored} orders tried` : "fewer than 2 API calls, nothing to reorder"})`}`);
      const at = reports.findIndex((x) => x.file === file && x.test === title);
      if (at >= 0) reports[at] = r; else reports.push(r);
    }
    fs.mkdirSync(path.join(cwd, ".antei"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".antei", "race.json"), JSON.stringify(reports, null, 2));
  }
  const reasons: string[] = [];
  if (t.failed) reasons.push(`${t.failed} of ${t.runs} burn-in runs failed`);
  if (!t.runs) reasons.push("no test ran");
  for (const r of races) if (r.verdict === "race-found") reasons.push(`"${r.test}" fails when ${r.rule}`);
  else if (r.verdict === "fails-without-reordering") reasons.push(`"${r.test}" fails in the normal order`);
  if (flag("no-race")) reasons.length || console.log(`${c.dim}race hunt skipped (--no-race)${c.r}`);
  const proof = makeProof({
    when: new Date().toISOString(),
    specs: rel.map((f) => ({ file: f, sha256: sha256(fs.readFileSync(path.join(cwd, f))) })),
    burnIn: { runs: t.runs, passed: t.passed, repeat, stressMs, retries: 0 },
    races, verdict: reasons.length ? "not-proven" : "flake-proof", reasons,
  });
  fs.writeFileSync(path.join(cwd, ".antei", "proof.json"), JSON.stringify(proof, null, 2));
  const md = proofMarkdown(proof);
  fs.writeFileSync(path.join(cwd, ".antei", "proof.md"), md + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
  console.log(`\n${proof.verdict === "flake-proof" ? `${c.grn}${c.b}FLAKE-PROOF${c.r}` : `${c.red}${c.b}NOT PROVEN${c.r}`}  proof ${proof.id} ${proof.signed ? "(signed)" : "(unsigned: set ANTEI_SIGNING_KEY in CI to sign)"}`);
  for (const r of reasons) console.log(`  - ${r}`);
  console.log(`${c.dim}receipt: .antei/proof.json   PR text: .antei/proof.md   check later: antei prove --check${c.r}`);
  process.exitCode = proof.verdict === "flake-proof" ? 0 : 1;
}

export function loadRaces(cwd: string): HuntReport[] {
  const f = path.join(cwd, ".antei", "race.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
}

async function doRace() {
  const spec = positional[0];
  if (!spec || !fs.existsSync(spec)) {
    console.error('usage: antei race <spec> [-g "test title"] [--budget 60] [--workers 4] [--seed 1]');
    process.exit(2);
  }
  const config = findConfig(path.dirname(path.resolve(spec)));
  const cwd = config ? path.dirname(config) : process.cwd();
  const file = path.relative(cwd, path.resolve(spec)).replace(/\\/g, "/");
  const gi = argv.indexOf("-g");
  const titles = gi >= 0 && argv[gi + 1] ? [argv[gi + 1]] : listTitles(cwd, file);
  if (!titles.length) { console.error("antei race: no tests found in " + spec); process.exit(2); }
  const reports = loadRaces(cwd);
  for (const title of titles) {
    console.log(`\n${c.b}● ${title}${c.r}`);
    const r = await hunt({
      file, title, cwd,
      budget: Number(opt("budget", "60")), workers: Number(opt("workers", "4")), seed: Number(opt("seed", "1")),
      log: (m) => console.log(`${c.dim}  ${m}${c.r}`),
    });
    if (r.verdict === "race-found") {
      const rule = r.rules.map(([a, b]) => `${shortKey(a)} arrives before ${shortKey(b)}`).join(" AND ");
      console.log(`  ${c.red}${c.b}RACE FOUND${c.r} fails when ${rule}`);
      console.log(`  first failure on run ${r.runsToFailure}; minimal order fails ${r.confirm!.failed}/${r.confirm!.runs}; ${(r.ms / 1000).toFixed(1)}s`);
    } else if (r.verdict === "fails-without-reordering") console.log(`  fails even in normal order: not a response-order race (try antei verify)`);
    else console.log(`  ${c.grn}no response-order race${c.r} in ${r.explored} orders`);
    const at = reports.findIndex((x) => x.file === file && x.test === title);
    if (at >= 0) reports[at] = r; else reports.push(r);
    fs.mkdirSync(path.join(cwd, ".antei"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".antei", "race.json"), JSON.stringify(reports, null, 2));
  }
  const races = reports.filter((r) => r.file === file && r.verdict === "race-found").map((r) => ({ title: r.test, rules: r.rules }));
  if (races.length) {
    const repro = writeRepro(path.join(cwd, file), races);
    console.log(`\nrepro test that fails every time (needs only @playwright/test): ${path.relative(process.cwd(), repro)}`);
  }
  console.log(`next: antei report   (adds the race to flake-proof.html)`);
}

async function doAiFix() {
  const spec = positional[0];
  if (!spec || !fs.existsSync(spec) || fs.statSync(spec).isDirectory()) { console.error("usage: antei fix <spec-file> --ai [--repeat 10] [--tries 3] [--dry]"); process.exit(2); }
  const provider = providerFromEnv(opt("model"));
  if (!provider) {
    console.error(`antei fix --ai needs an API key: set ANTHROPIC_API_KEY or OPENAI_API_KEY (and optionally ANTEI_AI_MODEL).\nThe key stays on your machine; antei sends the test file, its findings and its error messages to that provider.`);
    process.exit(2);
  }
  const config = findConfig(path.dirname(path.resolve(spec)));
  const cwd = config ? path.dirname(config) : process.cwd();
  const rel = path.relative(cwd, path.resolve(spec)).replace(/\\/g, "/");
  const stressArg = opt("stress");
  const res = await aiFix({
    cwd, spec: rel, repeat: Number(opt("repeat", "10")), tries: Number(opt("tries", "3")),
    stress: stressArg && /^\d+$/.test(stressArg) ? Number(stressArg) : 1500, provider, apply: flag("apply"), dry: flag("dry"),
    log: (m) => console.log(m.startsWith("  ") ? `${c.dim}${m}${c.r}` : m),
  });
  fs.mkdirSync(path.join(cwd, ".antei"), { recursive: true });
  // a log of every AI fix attempt, to measure accepted fixes, regressions and cost over time
  fs.appendFileSync(path.join(cwd, ".antei", "ai-fix-log.jsonl"), JSON.stringify({ spec: rel, when: new Date().toISOString(), provider: res.provider, attempts: res.attempts.length, verdict: res.verdict?.verdict || null, applied: res.kept, usage: res.usage, testMinutes: Number((res.testMinutes || 0).toFixed(2)), deterministic: res.deterministic?.verdict || null }) + "\n");
  const cost = `${res.attempts.length} attempt(s), ${res.usage ? `${res.usage.input + res.usage.output} tokens (${res.usage.input} in, ${res.usage.output} out)` : "tokens not reported"}, ${(res.testMinutes || 0).toFixed(1)} min of test runs`;
  if (res.verdict) {
    console.log(`\n${res.diff}\n`);
    const v = res.verdict, col = v.verdict === "SUPPORTED" ? c.grn : v.verdict === "REJECTED" ? c.red : c.yel;
    console.log(`${col}${c.b}${v.verdict}${c.r} ${verdictLine(v).slice(v.verdict.length + 2)}`);
    console.log(res.kept ? `${c.grn}written to ${rel}${c.r} (original in .antei/backup/)` : `proposed fix saved to ${res.proposed} for review. ${v.verdict === "SUPPORTED" ? `Approve it with: antei fix ${rel} --ai --apply  (or copy the file yourself)` : "Not applied: the evidence isn't strong enough."}`);
    console.log(`${c.dim}cost: ${cost}${c.r}`);
  } else if (res.deterministic?.verdict === "SUPPORTED") {
    console.log(`\n${c.grn}${c.b}SUPPORTED${c.r} the safe deterministic fix is enough: run \`antei fix ${path.dirname(rel)} --apply\`. ${c.dim}cost: ${cost}${c.r}`);
  } else if (res.attempts.length) {
    console.log(`\n${c.red}${c.b}NO SUPPORTED FIX${c.r} after ${res.attempts.length} attempt(s); ${rel} is unchanged. ${c.dim}cost: ${cost}${c.r}`);
    process.exitCode = 1;
  }
}

function doReplay() {
  const sub = positional[0];
  if (sub === "check") {
    const dir = positional[1] || ".";
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === ".git") continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (path.basename(d) === "__recordings__" && e.name.endsWith(".json")) files.push(p);
      }
    };
    walk(dir);
    let bad = 0;
    for (const f of files) {
      const leaks = Object.entries(findLeaks(fs.readFileSync(f, "utf8")));
      if (leaks.length) { bad++; console.log(`${c.red}✗${c.r} ${path.relative(process.cwd(), f)}  ${leaks.map(([k, n]) => `${n} ${k}`).join(", ")}`); }
    }
    console.log(bad ? `\n${c.red}${bad} of ${files.length} recording(s) contain secrets${c.r}` : `${c.grn}✓${c.r} ${files.length} recording(s), no secrets found`);
    process.exit(bad ? 1 : 0);
  }
  if (sub !== "record" || positional.length < 2) {
    console.error("usage: antei replay record <spec...>   |   antei replay check [dir]");
    process.exit(2);
  }
  const specs = positional.slice(1);
  const config = findConfig(path.dirname(path.resolve(specs[0])));
  const cwd = config ? path.dirname(config) : process.cwd();
  const rel = specs.map((s) => path.relative(cwd, path.resolve(s)).replace(/\\/g, "/"));
  const tries = Number(opt("tries", "3"));
  console.log(`recording ${rel.join(", ")} against the real APIs (a test is saved only from a passing run; up to ${tries} tries)...`);
  const best = new Map<string, any>();
  for (let t = 1; t <= tries; t++) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "antei-rec-"));
    spawnSync(process.platform === "win32" ? "npx.cmd" : "npx", ["playwright", "test", ...rel, "--retries=0", "--workers=1", "--reporter=line"], {
      cwd, stdio: "ignore", shell: process.platform === "win32", env: { ...process.env, ANTEI_REPLAY: "record", ANTEI_REPLAY_OUT: out },
    });
    for (const f of fs.existsSync(out) ? fs.readdirSync(out) : []) {
      const n = JSON.parse(fs.readFileSync(path.join(out, f), "utf8"));
      if (n.saved || !best.has(n.title)) best.set(n.title, { ...n, tries: t });
    }
    fs.rmSync(out, { recursive: true, force: true });
    if (best.size && [...best.values()].every((n) => n.saved)) break;
  }
  const notes = [...best.values()];
  if (!notes.length) { console.log(`${c.yel}nothing recorded: do your specs import { test } from "@nancys6549/antei/test"?${c.r}`); process.exit(1); }
  for (const n of notes) {
    if (!n.saved) { console.log(`${c.red}✗${c.r} ${n.title}  ${c.dim}${n.reason}${c.r}`); continue; }
    const red = Object.entries(n.redacted as Record<string, number>);
    console.log(`${c.grn}✓${c.r} ${n.title}  ${n.entries} response(s) → ${path.relative(process.cwd(), path.join(cwd, n.file))}${n.tries > 1 ? `  ${c.dim}(passed on try ${n.tries})${c.r}` : ""}`);
    console.log(red.length ? `  ${c.b}scrubbed:${c.r} ${red.map(([k, v]) => `${v} ${k}`).join(", ")}` : `  ${c.dim}no secrets found to scrub${c.r}`);
  }
  console.log(`\nnext: antei verify ${specs.join(" ")} --replay   (commit the __recordings__ folder with your tests)`);
}

function doReport() {
  const config = findConfig(process.cwd());
  const cwd = config ? path.dirname(config) : process.cwd();
  const before = loadRun(cwd, "before"), after = loadRun(cwd, "after");
  const races = loadRaces(cwd);
  if (!before && !after && !races.length) { console.error("antei report: no runs yet. Run `antei verify <spec>` or `antei race <spec>` first."); process.exit(2); }
  const raw = scanFiles(findSpecs(cwd), config);
  const rel = <T extends { file: string }>(x: T): T => ({ ...x, file: path.relative(cwd, x.file).replace(/\\/g, "/") });
  const scan = { ...raw, files: raw.files.map((f) => ({ ...rel(f), findings: f.findings.map(rel) })), config: raw.config.map(rel) };
  const out = opt("out", path.join(cwd, "flake-proof.html"))!;
  writeOut(out, renderReport({ project: path.basename(cwd), scan, before, after, races }));
  console.log(`wrote ${path.relative(process.cwd(), out) || out}`);
}

function doInit(dir: string) {
  const config = findConfig(dir);
  console.log(config ? `found ${path.relative(process.cwd(), config)}` : `${c.yel}no playwright.config.* found${c.r}; scanning anyway`);
  const res = doScan(dir, false, true);
  if (!res.files.length) { console.log(`\n${c.yel}${NO_SPECS(dir)}${c.r}`); return; }
  const worst = res.files.filter((f) => f.score > 0).sort((a, b) => b.score - a.score)[0];
  console.log(`\nnext:`);
  if (worst) console.log(`  antei verify ${path.relative(process.cwd(), worst.file)}    measure your most flake-prone spec`);
  console.log(`  antei fix ${dir}    see the fixes`);
}

function doAudit(dir: string) {
  if (!fs.existsSync(dir)) { console.error(`antei: not found: ${dir}`); process.exit(2); }
  const version = (() => { try { return require("../package.json").version; } catch { return undefined; } })();
  const r = buildFirstLook(dir, { name: opt("name"), offer: !flag("no-offer"), version });
  if (r.specs === 0) { console.error(`antei audit: ${NO_SPECS(dir)}\n  nothing written`); process.exit(2); }
  if (flag("json")) {
    const json = JSON.stringify(firstLookJson(dir, r), null, 2) + "\n";
    const out = opt("out");
    if (out) writeOut(out, json);
    else process.stdout.write(json);
    return;
  }
  const out = opt("out", "antei-first-look.md")!;
  writeOut(out, r.markdown + "\n");
  console.log(`${r.specs} spec file(s), ${r.findings} finding(s), ${r.ms} ms`);
  if (r.top[0]) console.log(`top finding: ${RULES[r.top[0].rule].title} at ${path.relative(process.cwd(), r.top[0].file)}:${r.top[0].line}`);
  console.log(`${c.grn}wrote ${out}${c.r}  ${c.dim}(read it before sending: every item is a pattern, not a proven flake)${c.r}`);
  // what to do next, with the command spelled out for someone who hasn't installed antei
  const local = playwrightInstalled(process.cwd()) && (() => { try { require.resolve("@nancys6549/antei/package.json", { paths: [process.cwd()] }); return true; } catch { return false; } })();
  const run = local ? "npx antei" : "npx @nancys6549/antei";
  const worst = r.top.find((f) => !/playwright\.config/.test(f.file));
  console.log(`\nnext:`);
  console.log(`  open ${out} and pick one finding you think is real`);
  if (worst) console.log(`  ${run} verify ${path.relative(process.cwd(), worst.file).replace(/\\/g, "/")} --repeat 20    measure it with retries off (needs @playwright/test)`);
  console.log(`  ${run} fix ${dir}    see the exact replacement for each finding`);
}

function doCompare() {
  const [baseRev, ...specs] = positional;
  if (!baseRev || !specs.length) {
    console.error("antei compare: give a base revision and at least one spec, e.g. antei compare origin/main tests/checkout.spec.ts --repeat 20");
    process.exit(2);
  }
  const config = findConfig(path.dirname(path.resolve(specs[0])));
  const cwd = config ? path.dirname(config) : process.cwd();
  const missing = specs.filter((s) => !fs.existsSync(path.resolve(s)));
  if (missing.length) { console.error(`antei compare: not found: ${missing.join(", ")}\n  paths are relative to the folder you run antei in (${process.cwd()})`); process.exit(2); }
  if (!playwrightInstalled(cwd)) { console.error(`antei compare: @playwright/test isn't installed in ${cwd}\n  install it first: npm i -D @playwright/test && npx playwright install chromium`); process.exit(2); }
  const rel = specs.map((s) => path.relative(cwd, path.resolve(s)).replace(/\\/g, "/"));
  const repeat = Number(opt("repeat", "20")), workers = Number(opt("workers", "1"));
  const gi = argv.indexOf("-g");
  const say = flag("json") ? console.error : console.log;
  say(`comparing ${rel.join(", ")} on ${baseRev} vs ${opt("head") || "your working tree"}: ${repeat}x each, retries 0, ${workers} worker(s)...`);
  let stop = false;
  process.on("SIGINT", () => { stop = true; });
  let r: ReturnType<typeof runCompare>;
  try {
    r = runCompare({ cwd, baseRev, headRev: opt("head"), specs: rel, repeat, workers, project: opt("project"), grep: gi >= 0 ? argv[gi + 1] : undefined, interrupted: () => stop,
      maxMinutes: opt("max-minutes") ? Number(opt("max-minutes")) : undefined,
      onBudget: (b) => say(b.reduced
        ? `budget: --max-minutes ${b.maxMinutes} fits ${b.used} runs per side (asked for ${b.requested}); about ${b.estimatedMinutes} min in total. Fewer runs means wider ranges and more "no clear change" results.`
        : `budget: ${b.used} runs per side fit in --max-minutes ${b.maxMinutes} (about ${b.estimatedMinutes} min)`),
      onDirty: () => console.error("antei compare: working tree has uncommitted or untracked files; head uses the current checkout, base uses the committed revision.") });
  } catch (e: any) {
    if (e instanceof CompareError) { console.error(`antei compare: ${e.message}`); process.exit(/interrupted/.test(e.message) ? 130 : 2); }
    const msg = String(e.message || e).replace(/^Playwright produced no JSON report\.\n?/, "").replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").filter((l) => l.trim() && !/^\s*at /.test(l)).slice(0, 6).map((l) => "  " + l.trim()).join("\n");
    console.error(`antei compare: Playwright stopped before running any test, so nothing was compared:\n${msg || "  (no error output)"}`);
    process.exit(2);
  }
  if (!r.tests.length || r.tests.every((t) => t.base.runs === 0 && t.head.runs === 0)) {
    console.error("antei compare: no test ran on either side. Check the spec path, -g title, --project and test.skip / test.only.");
    process.exit(2);
  }
  if (flag("record")) {
    const version = (() => { try { return require("../package.json").version; } catch { return undefined; } })();
    for (const side of [r.base, r.head]) {
      const e = entryFromRun(side.run, cwd, version);
      e.label = `compare:${side.label}`;
      e.revision = { commit: side.commit ? side.commit.slice(0, 12) : null, specsEdited: side.dirty };
      appendHistory(cwd, e);
    }
    say(`${c.dim}recorded both sides in .antei/history.jsonl (see: antei history)${c.r}`);
  }
  const md = compareMarkdown(r);
  if (flag("json")) {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, base: { rev: r.base.rev, commit: r.base.commit }, head: { rev: r.head.rev, commit: r.head.commit, uncommittedChanges: r.head.dirty },
      conditions: r.conditions, ...(r.budget ? { budget: r.budget } : {}), tests: r.tests.map((t) => ({ id: t.id, file: t.file, title: t.title, status: t.status, next: nextAction(t, r.conditions.repeat), base: t.base, head: t.head,
        improvement: { verdict: t.improvement.verdict, reason: t.improvement.reason, p: t.improvement.p, suggestRuns: t.improvement.suggestRuns },
        regression: { verdict: t.regression.verdict, reason: t.regression.reason, p: t.regression.p } })) }, null, 2) + "\n");
  } else console.log("\n" + md);
  const out = opt("md");
  if (out) { writeOut(out, md + "\n", "md"); say(`wrote ${out}`); }
  const html = opt("html");
  if (html) { writeOut(html, compareHtml(r, ["npx antei", ...argv.filter((a, i) => !(argv[i - 1] === "--html") && a !== "--html")].join(" ")), "html"); say(`wrote ${html} (fix confidence report)`); }
  const rate = opt("ci-cost-per-minute");
  if (rate) {
    const wall = (r.base.run.durationMs + r.head.run.durationMs) / 60000;
    say(`estimated CI cost: ${wall.toFixed(1)} min of test runs × $${rate}/min ≈ $${(wall * Number(rate)).toFixed(2)} (test time only; install and browser setup not included)`);
  }
  const worse = r.tests.filter((t) => t.status === "worse");
  if (flag("fail-on-regression") && worse.length) {
    console.error(`${c.red}${c.b}${worse.length} test(s) clearly worse on head${c.r} (--fail-on-regression): ${worse.map((t) => t.title).join(", ")}`);
    process.exit(1);
  }
}

function doHistory(filter?: string) {
  const config = findConfig(process.cwd());
  const cwd = config ? path.dirname(config) : process.cwd();
  const { entries, skipped, newer } = loadHistory(cwd);
  if (!entries.length) {
    console.error(`antei history: nothing recorded yet in ${path.relative(process.cwd(), historyFile(cwd)) || historyFile(cwd)}\n  record a run: antei verify <spec> --repeat 20 --record`);
    process.exit(2);
  }
  const h = analyzeHistory(entries, filter);
  if (!h.length) { console.error(`antei history: no recorded test matches "${filter}"`); process.exit(2); }
  if (flag("json")) { process.stdout.write(JSON.stringify({ schemaVersion: 1, recordedRuns: entries.length, skippedLines: skipped, newerFormatLines: newer, tests: h }, null, 2) + "\n"); return; }
  const md = historyMarkdown(h, skipped, newer);
  const out = opt("md");
  if (out) { writeOut(out, md + "\n", "md"); console.log(`wrote ${out}`); return; }
  console.log(md);
}

function doQuarantine() {
  const sub = positional[0];
  const config = findConfig(process.cwd());
  const root = config ? path.dirname(config) : process.cwd();
  const file = Q.findQuarantineFile(root) || path.join(root, ".antei", "quarantine.json");
  let entries = Q.load(file);
  const now = new Date();
  if (sub === "add") {
    const name = positional[1];
    const reason = opt("reason");
    if (!name || !reason) { console.error('antei quarantine add "<test title>" --reason "why" [--owner name] [--days 14]'); process.exit(2); }
    const days = Number(opt("days", "14"));
    if (!(days > 0 && days <= 30)) { console.error("antei: --days must be between 1 and 30"); process.exit(2); }
    entries = Q.add(entries, name, { days, reason, owner: opt("owner") });
    Q.save(file, entries);
    const e = entries.find((x) => x.test === name)!;
    console.log(`quarantined "${name}" until ${e.expires}${e.owner ? ` (owner: ${e.owner})` : ""}\nsaved ${path.relative(process.cwd(), file)}; commit it so CI sees it`);
  } else if (sub === "remove") {
    const name = positional[1];
    const before = entries.length;
    entries = entries.filter((e) => e.test !== name);
    Q.save(file, entries);
    console.log(before === entries.length ? `not in quarantine: "${name}"` : `released "${name}"`);
  } else if (sub === "list" || sub === undefined) {
    if (!entries.length) return console.log("quarantine is empty");
    for (const e of entries) {
      const state = Q.isExpired(e, now) ? `${c.red}EXPIRED${c.r}` : `until ${e.expires}`;
      console.log(`${state.padEnd(18)} ${e.test}  ${c.dim}${e.owner || "no owner"}: ${e.reason}${c.r}`);
    }
  } else if (sub === "check") {
    const expired = entries.filter((e) => Q.isExpired(e, now));
    if (!expired.length) { console.log(`quarantine ok: ${entries.length} parked test(s), none expired`); return; }
    for (const e of expired) console.error(`${c.red}expired ${e.expires}${c.r}  ${e.test}  ${c.dim}${e.owner || "no owner"}: ${e.reason}${c.r}`);
    console.error(`\n${expired.length} quarantined test(s) expired: fix them, or re-park with a new reason (antei quarantine add ... --days N)`);
    process.exit(1);
  } else {
    console.error(`antei quarantine: unknown subcommand "${sub}"`); process.exit(2);
  }
}

function doCi() {
  const base = opt("base", process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main")!;
  const failOn = (opt("fail-on", "none") as "high" | "medium" | "low" | "none");
  let res: ReturnType<typeof runCi>;
  try {
    res = runCi(process.cwd(), base);
  } catch (e: any) {
    const msg = String(e.message || e);
    console.error(e.noGit
      ? `antei ci: ${msg}. Install git, then run it inside a git checkout.`
      : e.noBase
      ? `antei ci: ${msg} in this checkout.\n  pass the branch to compare with (--base main), or in CI check out with fetch-depth: 0 so ${base} exists`
      : e.notRepo
      ? `antei ci: run it inside a git checkout (it compares your branch with ${base})\n  git said: ${msg.replace(/^not a git repository:\s*/, "")}`
      : `antei ci: git failed: ${msg.split("\n").find((l) => l.trim()) || msg}\n  in CI, check out with fetch-depth: 0 so ${base} exists`);
    process.exit(2);
  }
  const md = ciMarkdown(res);
  console.log(md);
  if (process.env.GITHUB_ACTIONS === "true") for (const a of ciAnnotations(res)) console.log(a);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
  const out = opt("out");
  if (out) writeOut(out, md + "\n");
  if (failOn !== "none" && failsAt(res, failOn)) {
    console.error(`\nantei: failing because this PR adds ${failOn}-severity issues (--fail-on ${failOn})`);
    process.exit(1);
  }
}

switch (cmd) {
  case "ci": doCi(); break;
  case "quarantine": doQuarantine(); break;
  case "scan": doScan(positional[0] || ".", flag("json")); break;
  case "fix": if (flag("ai")) doAiFix().catch((e) => { console.error(e.message || e); process.exit(1); }); else doFix(positional[0] || ".", flag("apply")); break;
  case "verify": if (flag("strict")) { doProve().catch((e) => { console.error(e.message || e); process.exit(1); }); } else doVerify(); break;
  case "replay": doReplay(); break;
  case "prove": doProve().catch((e) => { console.error(e.message || e); process.exit(1); }); break;
  case "race": doRace().catch((e) => { console.error(e.message || e); process.exit(1); }); break;
  case "report": doReport(); break;
  case "init": doInit(positional[0] || "."); break;
  case "audit": doAudit(positional[0] || "."); break;
  case "history": doHistory(positional[0]); break;
  case "compare": doCompare(); break;
  case "ui": doUi(); break;
  case undefined: case "-h": case "--help": case "help": console.log(HELP); break;
  default: console.error(`antei: unknown command "${cmd}"\n\n${HELP}`); process.exit(2);
}
