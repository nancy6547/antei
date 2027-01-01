/**
 * flake-proof.html: one self-contained file (no CDN, no external fonts), safe to
 * attach to a PR or send to a client. Light and dark mode, prints cleanly.
 */
import { FileReport, Finding, RULES, Rule } from "./scan";
import { suggestionFor } from "./fix";
import { Bucket, TestStat, VerifyRun, totals, conditionsOf } from "./verify";
import { verdict as statVerdict, failureUpperBound } from "./stats";
import type { HuntReport } from "./race/hunt";
import { shortKey } from "./race/key";

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

const BUCKET: Record<Bucket, { label: string; fix: string }> = {
  timing: { label: "Timing", fix: "A wait ran out. Replace fixed sleeps with web-first assertions: <code>await expect(locator).toBeVisible()</code>." },
  api_race: { label: "API race", fix: "The test read a value before the data arrived. Use a retrying assertion (<code>toHaveText</code>, <code>toHaveCount</code>) or wait for the response." },
  shared_state: { label: "Shared state", fix: "Another test left data behind. Give each test its own data (unique names, a fresh user) or reset it in <code>beforeEach</code>." },
  external_network: { label: "External network", fix: "A third-party call failed or was slow (429/5xx). Mock or replay it with <code>page.route</code> or a HAR file." },
  visual_env: { label: "Visual / environment", fix: "The element was covered, moving or off-screen. Wait for overlays and animations to settle, or set <code>reducedMotion: 'reduce'</code>." },
  locator: { label: "Ambiguous locator", fix: "The locator matched several elements. Make it unique: <code>getByRole(..., { name })</code> or <code>getByTestId</code>." },
  unknown: { label: "Unclassified", fix: "No known pattern in the error. Open the trace for one failing run." },
};

const strip_ = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const RULES_TAIL = "Rules: change only what's needed in this test. Don't add waitForTimeout, sleeps or retries. Prefer web-first assertions (expect(locator).toBeVisible / toHaveText / toHaveCount) and getByRole / getByTestId locators.";
function copyBtn(prompt: string) {
  return `<button class="cp" data-copy="${esc(prompt)}">Copy fix prompt for Cursor / Claude</button>`;
}

const SEV_ORDER = { high: 0, medium: 1, low: 2 } as const;

function badgeLine(run: VerifyRun | null) {
  if (!run) return "";
  const t = totals(run);
  return `${t.passed}/${t.runs} passed`;
}

export function prBadgeMarkdown(before: VerifyRun | null, after: VerifyRun | null): string {
  const a = after || before;
  if (!a) return "";
  const t = totals(a);
  const color = t.failed === 0 ? "brightgreen" : t.flaky ? "orange" : "red";
  const text = encodeURIComponent(`${t.passed}/${t.runs} pass, retries 0`).replace(/-/g, "--");
  const mode = [a.stress ? `stress 0-${a.stress.maxDelayMs} ms` : "", a.shadow ? "shadow mode" : ""].filter(Boolean).join(", ");
  const line = before && after
    ? `Flake check: **${badgeLine(before)} → ${badgeLine(after)}** (repeat ${after.repeat}×, retries 0${mode ? ", " + mode : ""}, measured with antei)`
    : `Flake check: **${badgeLine(a)}** (repeat ${a.repeat}×, retries 0${mode ? ", " + mode : ""}, measured with antei)`;
  return `![flake-proof](https://img.shields.io/badge/flake--proof-${text}-${color})\n\n${line}`;
}

function strip(t: TestStat): string {
  const o = t.outcomes && t.outcomes.length ? t.outcomes : [...Array(t.passed).fill("p"), ...Array(t.failed).fill("f")];
  return `<div class="strip" aria-label="${t.passed} of ${t.runs} runs passed">${o.map((x, i) => `<span class="sq ${x === "p" ? "ok" : "bad"}" title="run ${i + 1}: ${x === "p" ? "passed" : "failed"}"></span>`).join("")}</div>`;
}

function verdict(before: VerifyRun | null, after: VerifyRun | null) {
  const a = after || before!;
  const ta = totals(a);
  if (before && after) {
    const tb = totals(before);
    const v = statVerdict({ passed: tb.passed, runs: tb.runs }, { passed: ta.passed, runs: ta.runs }, conditionsOf(before), conditionsOf(after));
    const cls = v.verdict === "SUPPORTED" ? "good" : v.verdict === "REJECTED" ? "bad" : "warn";
    const title = v.verdict === "SUPPORTED" ? "Fix supported" : v.verdict === "REJECTED" ? "Fix rejected" : "Inconclusive";
    return { cls, title, text: v.reason + (v.suggestRuns ? ` Run --repeat ${v.suggestRuns} on both to tell.` : "") };
  }
  if (ta.failed === 0) return { cls: "good", title: "No failures seen", text: `All ${ta.runs} runs passed with retries off. That doesn't prove it never fails: the failure rate is likely below ${Math.round(failureUpperBound(ta.runs) * 100)}%.` };
  if (ta.flaky) return { cls: "warn", title: "Flaky", text: `${ta.flaky} test(s) pass only some of the time. With retries on, CI would hide this.` };
  return { cls: "bad", title: "Failing", text: `${ta.broken} test(s) failed every run.` };
}

function stat(label: string, value: string, sub: string, cls = "") {
  return `<div class="stat"><div class="label">${label}</div><div class="value ${cls}">${value}</div><div class="sub">${sub}</div></div>`;
}

function runsSection(title: string, run: VerifyRun) {
  const rows = run.tests.map((t) => {
    const cls = t.failed === 0 ? "ok" : t.passed === 0 ? "bad" : "warn";
    const avg = t.totalMs && t.runs ? `${(t.totalMs / t.runs / 1000).toFixed(1)}s` : "";
    const e0 = t.errors[0];
    const prompt = e0 ? [`Fix a flaky Playwright test. It failed ${t.failed} of ${t.runs} runs with retries off.`, `Test: "${t.title}" in ${t.file}`, `Error: ${e0.message.slice(0, 600)}`, `Likely cause: ${BUCKET[e0.bucket].label}. ${strip_(BUCKET[e0.bucket].fix)}`, RULES_TAIL, `Then prove it: npx antei verify ${t.file} --repeat 10 --stress`].join("\n") : "";
    const err = e0 ? `<div class="err">${esc(e0.message.slice(0, 220))}</div>${t.passed < t.runs ? copyBtn(prompt) : ""}` : "";
    return `<tr><td><div class="tname">${esc(t.title)}</div><div class="fname">${esc(t.file)}</div>${err}</td><td>${strip(t)}</td><td class="num ${cls}">${t.passed}/${t.runs}</td><td class="num muted">${avg}</td></tr>`;
  }).join("");
  return `<section><h2>${title}</h2><div class="tw"><table><thead><tr><th>Test</th><th>Every run</th><th class="num">Passed</th><th class="num">Avg</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

function causes(run: VerifyRun) {
  const count = new Map<Bucket, { n: number; evidence: string }>();
  for (const t of run.tests) for (const e of t.errors) {
    const c = count.get(e.bucket) || { n: 0, evidence: e.evidence };
    c.n++; count.set(e.bucket, c);
  }
  if (!count.size) return "";
  const total = [...count.values()].reduce((s, c) => s + c.n, 0);
  const rows = [...count.entries()].sort((a, b) => b[1].n - a[1].n).map(([b, c]) => `
    <div class="cause"><div class="cause-head"><b>${BUCKET[b].label}</b><span class="muted">${c.n} failure(s)</span></div>
    <div class="bar"><span style="width:${Math.max(4, pct(c.n, total))}%"></span></div>
    <div class="fix">${BUCKET[b].fix}</div><div class="evidence">Evidence: ${esc(c.evidence)}</div></div>`).join("");
  return `<section><h2>Why it failed</h2>${rows}</section>`;
}

function scanSection(scan: { files: FileReport[]; config: Finding[] }) {
  const all = [...scan.files.flatMap((f) => f.findings), ...scan.config].filter((f) => !f.intentional)
    .sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
  if (!all.length) return `<section><h2>Static scan</h2><p class="muted">No flake-prone patterns found.</p></section>`;
  const byRule = new Map<Rule, Finding[]>();
  for (const f of all) byRule.set(f.rule, [...(byRule.get(f.rule) || []), f]);
  const groups = [...byRule.entries()].map(([rule, fs]) => {
    const items = fs.slice(0, 8).map((f) => {
      const s = suggestionFor(f);
      const [head, ...rest] = (s || "").split("\n");
      const example = rest.map((l) => l.trim()).filter(Boolean).join("\n");
      const prompt = [`Fix a flaky Playwright test.`, `File: ${f.file}:${f.line}`, `Code: ${f.snippet}`, `Problem: ${RULES[rule].title}. ${RULES[rule].why}`, s ? `Suggested fix: ${s.replace(/\s+/g, " ").trim()}` : "", RULES_TAIL, `Then prove it: npx antei verify ${f.file} --repeat 10 --stress`].filter(Boolean).join("\n");
      return `<li><div class="where">${esc(f.file)}:${f.line}</div><pre class="code">${esc(f.snippet)}</pre>${s ? `<div class="suggest">${esc(head.replace(/, e\.g\.$/, ""))}${example ? ", for example:" : ""}</div>${example ? `<pre class="code eg">${esc(example)}</pre>` : ""}` : ""}${copyBtn(prompt)}</li>`;
    }).join("");
    const more = fs.length > 8 ? `<div class="muted">+ ${fs.length - 8} more</div>` : "";
    return `<details ${fs[0].severity === "high" ? "open" : ""}><summary><span class="pill ${fs[0].severity}">${fs[0].severity}</span> <b>${esc(RULES[rule].title)}</b> <span class="muted">× ${fs.length}</span></summary>
      <p class="why">${esc(RULES[rule].why)}</p><ul class="findings">${items}</ul>${more}</details>`;
  }).join("");
  return `<section><h2>Static scan <span class="muted small">${all.length} issue(s), no browser launched</span></h2>${groups}</section>`;
}

function shadowSection(run: VerifyRun | null) {
  if (!run || !run.shadow) return "";
  const rows = Object.entries(run.shadow.byEndpoint).sort((a, b) => b[1] - a[1])
    .map(([ep, n]) => `<tr><td><code>${esc(ep)}</code></td><td class="num">${n}</td></tr>`).join("");
  return `<section><h2>Shadow mode</h2><p><b>${run.shadow.faked}</b> risky request(s) in ${run.shadow.testsWithFakes} run(s) got a realistic fake success instead of reaching your server. The tests ran their real flow against real staging and nothing real happened.</p>
  ${rows ? `<div class="tw"><table><thead><tr><th>Endpoint</th><th class="num">Times faked</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}</section>`;
}

function raceSection(races: HuntReport[]) {
  if (!races.length) return "";
  const rows = races.map((r) => {
    if (r.verdict === "race-found") {
      const rule = r.rules.map(([a, b]) => `<code>${esc(shortKey(a))}</code> arrives before <code>${esc(shortKey(b))}</code>`).join(" and ");
      const err = r.failing?.error ? `<div class="err">${esc(r.failing.error.split("\n")[0].slice(0, 220))}</div>` : "";
      const order = r.minimalOrder ? `<div class="order">${r.minimalOrder.map((k) => `<span>${esc(shortKey(k))}</span>`).join("<i>→</i>")}</div>` : "";
      const prompt = [`Fix a race condition in a Playwright test (and probably in the app).`, `Test: "${r.test}" in ${r.file}`, `It fails every time when ${r.rules.map(([a, b]) => `${shortKey(a)} arrives before ${shortKey(b)}`).join(" and ")}.`, r.failing?.error ? `Error: ${r.failing.error.split("\n")[0]}` : "", `The page must not depend on which response comes back first: render only after both are loaded, or ignore stale responses. In the test, wait for the final state with a retrying assertion.`, `Prove it: run the generated *.race-repro.spec.ts file. It must pass.`].filter(Boolean).join("\n");
      return `<div class="race found"><div class="race-head"><span class="pill high">race found</span> <b>${esc(r.test)}</b></div>
        <p>Fails when ${rule}. First failure on run ${r.runsToFailure}; the exact order then failed ${r.confirm?.failed}/${r.confirm?.runs} times.</p>${order}${err}
        <div class="muted small">A test that forces this order and fails every time was written next to the spec (<code>*.race-repro.spec.ts</code>). It needs only @playwright/test, so you can attach it to a bug report.</div>${copyBtn(prompt)}</div>`;
    }
    if (r.verdict === "fails-without-reordering") return `<div class="race"><b>${esc(r.test)}</b> <span class="muted">fails in the normal order too, so the cause is not response order.</span></div>`;
    return `<div class="race"><span class="pill low">no race</span> <b>${esc(r.test)}</b> <span class="muted">${r.explored} response orders tried, none broke it.</span></div>`;
  }).join("");
  return `<section><h2>Response-order races <span class="muted small">which API answer arriving first breaks the test</span></h2>${rows}</section>`;
}

const workersText = (r: { workers?: number }) => (r.workers || 1) > 1 ? `${r.workers} workers in parallel` : "one worker";

export function renderReport(opts: { project: string; scan?: { files: FileReport[]; config: Finding[] }; before: VerifyRun | null; after: VerifyRun | null; races?: HuntReport[] }): string {
  const { before, after, scan } = opts;
  const races = opts.races || [];
  const main = after || before;
  const found = races.filter((r) => r.verdict === "race-found");
  const v = main ? verdict(before, after) : found.length ? { cls: "bad", title: `${found.length} race(s) found`, text: "The exact response order that breaks each test is below, with a repro test that fails every time." } : races.length ? { cls: "good", title: "No response-order races", text: `${races.length} test(s) checked.` } : null;
  const md = prBadgeMarkdown(before, after);
  const stats: string[] = [];
  const cond = (r: VerifyRun) => [r.stress ? `API calls slowed 0-${r.stress.maxDelayMs} ms` : "normal run", r.shadow ? "shadow mode" : ""].filter(Boolean).join(", ");
  if (before) { const t = totals(before); stats.push(stat(after ? "Before" : "Pass rate", `${t.passed}/${t.runs}`, `${pct(t.passed, t.runs)}% passed · ${cond(before)}`, t.failed ? "bad" : "ok")); }
  if (after) { const t = totals(after); stats.push(stat("After", `${t.passed}/${t.runs}`, `${pct(t.passed, t.runs)}% passed · ${cond(after)}`, t.failed ? "bad" : "ok")); }
  if (main) {
    const t = totals(main);
    const fb = before && after ? totals(before).flaky : null;
    stats.push(stat("Flaky tests", fb !== null ? `${fb} → ${t.flaky}` : String(t.flaky), `${t.broken} always failing · ${t.tests} test(s)`, t.flaky ? "warn" : fb ? "ok" : ""));
    stats.push(stat("Each test ran", `${main.repeat}×`, `retries off, ${workersText(main)}, so a flaky test can't pass on a retry`));
  }
  const when = new Date().toISOString().slice(0, 16).replace("T", " ");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flake proof · ${esc(opts.project)}</title>
<style>
:root{--bg:#fafaf9;--card:#fff;--fg:#18181b;--muted:#71717a;--line:#e4e4e7;--ok:#15803d;--okbg:#dcfce7;--bad:#b91c1c;--badbg:#fee2e2;--warn:#b45309;--warnbg:#fef3c7;--code:#f4f4f5;--accent:#4f46e5}
@media (prefers-color-scheme:dark){:root{--bg:#0c0c0e;--card:#16161a;--fg:#f4f4f5;--muted:#a1a1aa;--line:#27272a;--ok:#4ade80;--okbg:#052e16;--bad:#f87171;--badbg:#450a0a;--warn:#fbbf24;--warnbg:#451a03;--code:#1f1f24;--accent:#818cf8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1040px;margin:0 auto;padding:40px 24px 64px}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;margin-bottom:20px}
h1{font-size:28px;margin:0;letter-spacing:-.02em}.meta{color:var(--muted);font-size:13px}.brand{font-weight:700;color:var(--accent)}
h2{font-size:18px;margin:0 0 14px;letter-spacing:-.01em}.small{font-size:13px;font-weight:400}
section,.verdict{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px;margin-top:16px}
.verdict{display:flex;gap:16px;align-items:center}.verdict .dot{width:14px;height:14px;border-radius:50%;flex:none}
.verdict.good{border-color:var(--ok);background:var(--okbg)}.verdict.good .dot{background:var(--ok)}
.verdict.warn{border-color:var(--warn);background:var(--warnbg)}.verdict.warn .dot{background:var(--warn)}
.verdict.bad{border-color:var(--bad);background:var(--badbg)}.verdict.bad .dot{background:var(--bad)}
.verdict b{font-size:18px;display:block}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:16px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.label{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.value{font-size:34px;font-weight:750;letter-spacing:-.02em;margin:2px 0}.sub{font-size:13px;color:var(--muted)}
.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}.muted{color:var(--muted)}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);text-align:left;font-weight:600}
td,th{padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}tr:last-child td{border-bottom:0}.num{text-align:right;white-space:nowrap}
.tname{font-weight:600}.fname{font-size:12px;color:var(--muted)}.err{font:12px ui-monospace,Menlo,Consolas,monospace;color:var(--muted);margin-top:4px}
.strip{display:flex;gap:3px;flex-wrap:wrap;max-width:320px}.sq{width:14px;height:14px;border-radius:3px}.sq.ok{background:var(--ok)}.sq.bad{background:var(--bad)}
.cause{padding:12px 0;border-bottom:1px solid var(--line)}.cause:last-child{border-bottom:0}.cause-head{display:flex;justify-content:space-between}
.bar{height:8px;background:var(--code);border-radius:6px;margin:8px 0;overflow:hidden}.bar span{display:block;height:100%;background:var(--bad);border-radius:6px}
.fix{font-size:14px}.evidence{font-size:12px;color:var(--muted);margin-top:4px}
details{border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:10px 0}summary{cursor:pointer}
.pill{font-size:11px;text-transform:uppercase;letter-spacing:.05em;padding:2px 8px;border-radius:999px;font-weight:700}
.pill.high{background:var(--badbg);color:var(--bad)}.pill.medium{background:var(--warnbg);color:var(--warn)}.pill.low{background:var(--code);color:var(--muted)}
.why{color:var(--muted);font-size:14px}.findings{list-style:none;padding:0;margin:0}.findings li{padding:8px 0;border-top:1px dashed var(--line)}
.where{font:12px ui-monospace,Menlo,Consolas,monospace;color:var(--muted)}
pre.code,code{font-family:ui-monospace,Menlo,Consolas,monospace;background:var(--code);border-radius:6px}
pre.code{padding:8px 10px;margin:4px 0;font-size:13px;white-space:pre-wrap;word-break:break-word}code{padding:1px 5px;font-size:.92em}
.suggest{font-size:13px;margin-top:6px}pre.code.eg{border-left:3px solid var(--accent)}.suggest::before{content:"→ ";color:var(--accent);font-weight:700}
.md{position:relative}.md pre{background:var(--code);padding:14px;border-radius:10px;white-space:pre-wrap;font:13px ui-monospace,Menlo,Consolas,monospace;margin:0}
button{position:absolute;top:10px;right:10px;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:8px;padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}
button.cp{position:static;margin-top:8px;font-size:12px;padding:4px 10px;color:var(--accent)}
.race{padding:12px 0;border-bottom:1px solid var(--line)}.race:last-child{border-bottom:0}.race p{margin:6px 0}
.order{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0}.order span{font:12px ui-monospace,Menlo,Consolas,monospace;background:var(--code);padding:3px 8px;border-radius:6px}.order i{color:var(--muted);font-style:normal}
footer{margin-top:24px;color:var(--muted);font-size:13px}
@media print{body{background:#fff}section,.verdict,.stat{break-inside:avoid}button{display:none}details{display:block}details>*{display:block}}
</style></head><body><div class="wrap">
<header><div><h1>Flake proof · ${esc(opts.project)}</h1><div class="meta">${when} UTC · <span class="brand">antei</span></div></div></header>
${v ? `<div class="verdict ${v.cls}"><span class="dot"></span><div><b>${v.title}</b>${esc(v.text)}</div></div>` : ""}
${stats.length ? `<div class="stats">${stats.join("")}</div>` : ""}
${main ? causes(before || main) : ""}
${before ? runsSection(after ? "Before: every run" : "Every run", before) : ""}
${after ? runsSection("After: every run", after) : ""}
${raceSection(races)}
${shadowSection(main)}
${scan ? scanSection(scan) : ""}
${md ? `<section><h2>Paste into your PR</h2><div class="md"><button onclick="navigator.clipboard.writeText(document.getElementById('md').innerText).then(()=>{this.textContent='Copied'})">Copy</button><pre id="md">${esc(md)}</pre></div></section>` : ""}
${main ? `<footer>Each test ran ${main.repeat} times with retries off and ${workersText(main)}, so a flaky test can't pass on a retry. Command: <code>${esc(main.command)}</code></footer>` : ""}
</div><script>document.querySelectorAll("button.cp").forEach(function(b){b.onclick=function(){navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function(){var t=b.textContent;b.textContent="Copied, paste into your AI editor";setTimeout(function(){b.textContent=t},2000)})}})</script></body></html>`;
}
