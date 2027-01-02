# Changelog

## 0.5.0 (released 2 Jan 2027)

- **Fewer false alarms on deliberate sleeps.** A `waitForTimeout` is now marked intentional (kept as low, out of the risk score) when a comment next to it says why it is deliberate (for example `NOSONAR`, "intentional", "asserting the absence of…"), or when the next line checks that a value captured before the sleep has not changed (`const still = …; waitForTimeout(300); expect(…).toBe(still)`). A lint disable or "to prevent timeouts" comment does not count. Benchmark unchanged: 51/53 on the tuning set, 39/44 held out; on 9 real repos it removed 2 findings, both checked by hand as deliberate (Formbricks, Novu).
- **`antei ui`: a local workspace in your browser.** Run it in a Playwright project and it opens `http://127.0.0.1:4747` with five views over what antei already computes: an overview (spec files, findings by severity, most flake-prone files, next steps), findings with the exact source line highlighted and the suggested fix, fix review (the safe automatic diff plus suggestions, with the command to apply), runs and verdicts (saved `verify` runs, before/after with the verdict, 95% ranges, failure signatures gone or new, per-test pass rates), and history from `--record`. Keyboard: `1`–`5` switch views, `j`/`k` move through findings, `Ctrl+K` searches files and views.
  - Read-only: nothing is written from the browser. It listens on 127.0.0.1 only, refuses requests whose Host header isn't local, and never serves a file outside the project folder.
  - Features that live only in the CLI today (live runs, AI fixes) and the planned browser debugger are shown as such, not as working screens.
  - `--port` (default 4747) and `--no-open`. 9 new tests (`test/ui.test.js`).
  - Findings can be searched by file, pattern or message and downloaded as Markdown or JSON. Each suggestion has a copy button.
- `antei report`: tables scroll on narrow screens instead of widening the page.
- docs: fresh pre-registered benchmark (docs/benchmark-fresh.md, bench/fresh/): 25 of 26 pattern fixes flagged on 4 unseen repos with 0.4.9 frozen; 39 of 512 (8%) of all flaky fixes.

## 0.4.9 (released 1 Jan 2027)

- **Fix confidence report:** `antei compare --html report.html` writes one self-contained page for PR review. Per test, it shows the pass rate with its 95% range on both sides, failure signatures gone, new or on both sides, test time, whether the conditions matched, and a recommended next step. It has no scripts and loads nothing from the network, and test titles are escaped.
- **Next step per test**, in the Markdown and JSON output too (`next`). A summary line counts improved, worse and no-clear-change results and the total run time.
- **Time budget:** `--max-minutes N` times 3 runs of the base first, then sizes the rest so both sides fit. The run count depends only on timing, never on pass or fail results, so the verdict's statistics stay valid. When it has to run fewer than `--repeat`, the terminal, Markdown, HTML and JSON (`budget`) all say so.
- **Cost estimate:** `--ci-cost-per-minute 0.008` prints test-time minutes × price, excluding install and browser setup.
- The GitHub Actions example uses `--max-minutes 15` and adds the HTML report to its evidence artifact.


## 0.4.8 (released 29 Dec 2026)

- **`compare` stops if the browser can't start.** It used to report every test as failing, which read like a real 0% pass rate. Now it says the browser failed to launch, and nothing is compared or recorded.
- **Clearer "no clear change" lines.** Comparing a revision with itself printed "REJECTED: the fix passed 57%…" under a "no clear change" result. Now it says "No clear difference: base 25/40 (63%), head 23/40 (58%)…", with a suggested `--repeat` when more runs could tell.
- The starter's `package-lock.json` is ignored, so `npm install` in the starter doesn't leave an untracked file that marks every compare as "uncommitted changes".

## 0.4.7 (released 29 Dec 2026)

- **`antei compare <base> <spec...>`** runs the specs on a base revision and on your working tree (or `--head <rev>`) under the same conditions: retries 0, same `--repeat`, `--workers`, `-g` and `--project`.
  - Per test, it reports improved / worse / no clear change, with both pass counts, test time, the verdict and its chance level, and failure signatures that are gone, new, or on both sides.
  - `--record` adds both sides to history. `--md` writes PR text, and `--json` is for scripts.
  - `--fail-on-regression` is opt-in.
  - The base revision runs in a temporary git worktree, so the working directory and uncommitted changes are never touched.
- **Interrupted runs are never saved.** If Playwright was stopped (Ctrl+C), `verify` and `compare` say so, save and record nothing, and `compare` removes its worktree.
- **`examples/github-actions/antei-compare.yml`** compares the specs a PR changed on base vs the PR. It writes the result to the job summary and keeps `.antei/history.jsonl` between runs with `actions/cache`. Blocking only happens when `ANTEI_BLOCK_ON_REGRESSION` is set to `true`. Documented in `docs/github-actions-compare.md`.

## 0.4.6 (released 29 Dec 2026)

- README and npm description lead with "Find likely flaky Playwright tests. Verify fixes with evidence." No code changes.

## 0.4.5 (released 28 Dec 2026)

- **Options are checked before anything runs.**
  - A mistyped option (`--repat 5`) now stops with "Did you mean --repeat?". Before, it was ignored, ran the default 10x and overwrote the saved result.
  - `--repeat`, `--workers`, `--tries`, `--budget` and `--days` must be whole numbers of at least 1. `--repeat 0` used to save a 1-run baseline, and `--repeat abc` printed "NaNx".
  - Options that need a value (`--out`, `--md`, `--label`, `-g`...) say so when it's missing.
- **`antei verify -g "title"`** runs only matching tests (Playwright's `--grep`). It used to be silently ignored. A title that matches nothing stops with "no test ran", and nothing is saved.
- **Unwritable output paths** for `--out` / `--md` (missing folder, no permission) give a one-line reason and exit 2, instead of a stack trace.
- **History doesn't crash on bad lines.** Lines with missing fields are skipped and counted. Lines written by a newer antei are named, with the update command. Before, an incomplete line crashed `antei history`.
- **History shows time and whether a failure is still there.**
  - A Test time column, plus a total per test: recorded runs, test runs, test time.
  - Each recurring failure says whether the latest run still saw it ("not seen in the latest run (20 runs, which doesn't prove it's gone)").
  - `--json` adds `newerFormatLines`, and `recurring[].inLatest` / `latestRuns`.



- **Follows page-object helpers before flagging a read.** If the line right before a read-once check awaits a helper such as `n8n.dataTableDetails.search('a')`, and that helper waits for the page (waitForResponse, locator.waitFor, a web-first expect, or another helper of its own class that does), the read isn't flagged.
  - antei indexes the non-spec files under the Playwright config's folder, capped at 3,000 files, and only when a scan has a possible read-once finding.
  - A call is matched to its class through `x: Class`, `x = new Class(...)` or the property name (`dataTableDetails` → `DataTableDetails`). When the class can't be found, every method with that name has to wait.
  - It follows one helper call from the test, plus that helper's calls into its own class.
- **Measured:** antei 0.4.3 flagged n8n's `details.spec.ts:623`, but `search()` waits for the rows response and the render, so that was a false positive. Against 0.4.3, on 14 local repos, the only change is n8n: 16 → 13 findings, all three after helpers that wait. Every other repo has identical findings. Scans of repos with page objects take up to about 1 s longer (Formbricks 0.7 s → 1.7 s).
- **Limits:** it matches by name, not full type checking. It doesn't follow fixtures from other packages, or helpers more than one call away from the test.

## 0.4.3 (released 28 Dec 2026)

- **Fewer false positives:** a page read inside `expect(async () => { … }).toPass()` or `expect.poll(…)` is no longer flagged as read-once, because Playwright re-runs the whole block on every attempt. A value read before the block and asserted inside it is still flagged. Found while writing a fix for n8n's `details.spec.ts`, where antei flagged its own suggested fix. On the local scan corpus, this removed exactly that one finding and changed nothing else.

## 0.4.1 (released 28 Dec 2026)

- **Local reliability history.**
  - `antei verify … --record` appends each run to `.antei/history.jsonl`: commit, spec edits, conditions, per-test counts, failure signatures and time.
  - `antei history [file or title]` shows:
    - every recorded run per test, with 95% ranges
    - a verdict for the latest run against the previous run under the same conditions, and when there is none, which setting differs
    - a verdict against the last matching run that had failures, when that isn't the previous run
    - failure signatures seen in 2 or more runs
  - `--md file` writes the same as a PR summary, and `--json` prints it.
  - Unreadable lines are skipped and counted. Nothing is uploaded.
- With `--record`, `verify` no longer prints a confusing INCONCLUSIVE against a saved "before" made under other conditions. It points to `antei history` instead.
- It reuses verify's failure signatures, the stats verdict, interval and condition matching.


## 0.3.4 (released 28 Dec 2026)

What 0.3.3 on npm is missing. npm's 0.3.3 was published from commit `323e4eb`, before the beta-readiness commit `89f445e`. This release ships that commit plus the onboarding changes below.

- `fix` shows the exact web-first assertion for each read-once check.
- The HTML report states the real worker count.
- `antei ci` names a missing base branch.
- The shadow summary no longer reads as a full guarantee.
- The README on npm drops the overclaims ("nothing real happening", "proves the fix") and lists shadow mode's limits.
- The demo imports the published package name.
- New: `audit` ends with the next commands, spelled with the scoped name (`npx @nancys6549/antei …`) when antei isn't installed in the project. `npx antei` without installing first fails, because the unscoped name `antei` isn't ours on npm.
- New: `examples/starter`, a standalone project with one flaky test, no server and no network. A trial user can copy it anywhere.

## 0.3.3 (published 28 Dec 2026 from `323e4eb`)

First-run reliability and honest verdicts. No new detection rules. The items marked *(0.3.4)* below were committed later and are **not** in the npm 0.3.3 package.

**Clear errors instead of silent or misleading results**
- `verify` with a spec path that doesn't exist: exits 2 with `not found`. It used to print "0/0 runs passed" and save a useless "before" run.
- `verify` without `@playwright/test` installed: exits 2 with the install command.
- A bad `--project` or a config that fails to load: "Playwright stopped before running any test" plus Playwright's own error line, with no stack trace. Nothing is saved.
- No test ran: nothing is saved, so your next run still counts as the "before".
- `init` and `audit` in a folder with no specs say where to run. `audit` writes nothing and exits 2.
- `antei ci`:
  - Outside a git checkout, including when a parent folder has a broken `.git` (common on Windows home folders): exits 2 with git's own reason.
  - With git missing from `PATH`: says so.
  - *(0.3.4)* With a base branch that doesn't exist: names the branch and suggests `--base main` or `fetch-depth: 0`.

**Verdicts**
- A comparison with too few runs is now INCONCLUSIVE, with a suggested `--repeat`, instead of REJECTED. For example, 3/6 → 3/6 used to say REJECTED.
- REJECTED now needs enough runs for a real fix to have shown up, or a clearly worse result (Fisher p < 0.05).

**Output**
- `verify --json`:
  - conditions, totals with 95% intervals, per-test results and failure signatures
  - with a "before" run: the verdict, p-value, `suggestRuns`, and which signatures disappeared or appeared
- `audit --json` (schema 1).
- *(0.3.4)* `fix` suggestions for read-once checks now show the exact web-first assertion for that line, for example `await expect(page.locator("#status")).toHaveText("Loaded");`. They're suggestions only and never applied automatically.
- *(0.3.4)* The HTML report states the real worker count instead of always saying "one worker".

**Packaging**
- `./package.json` is exported, so tools can read the installed version.
- *(0.3.4)* The demo now imports `@nancys6549/antei/test`, the published name, instead of the old `antei/test`.

**Docs**
- README:
  - a 3-command quick start and a "first run doesn't work" table
  - *(0.3.4)* the tagline no longer promises "nothing real happening" on staging
  - *(0.3.4)* a new list of what shadow mode does not cover (non-browser requests, GraphQL, unusual endpoint names, server-side effects)
  - *(0.3.4)* tests pin that documented shadow behaviour

## 0.3.2

- PR check annotations on changed lines; the verify hint uses the scoped package name; an experimental helper read-once rule (off by default).

## 0.3.1 and earlier

- See the git history.
