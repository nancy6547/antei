<p align="center"><img src="https://raw.githubusercontent.com/nancy6547/antei/main/assets/brand/antei-banner.png" alt="antei: find likely flaky Playwright tests, verify fixes with evidence" width="100%"></p>

# antei 安定

**Website:** https://antei.pages.dev

**Scan any public repo in your browser, no install:** [antei.pages.dev/scan.html](https://antei.pages.dev/scan.html). Paste a GitHub link, and antei's real scanner reads the Playwright tests right in your browser and points to each likely flaky line. Nothing is uploaded. Example: [documenso/documenso](https://antei.pages.dev/scan.html?repo=documenso/documenso)

**Find likely flaky Playwright tests. Verify fixes with evidence.**

antei scans your specs for the patterns behind flaky tests, measures a fix with retries off and gives a verdict, and keeps a local history of every run. Advanced features: shadow mode, race hunting, recorded replays and CI checks. They're further down.

A flaky test passes on retry, so CI stays green while the bug ships. antei finds the patterns that cause flakiness in under a second, fixes the ones that are provably safe, and measures the fix with a matched before/after burn-in and a statistical verdict you can paste into a PR.

![flake proof report](docs/sample-flake-proof.png)

## Fixes sent upstream

Fixes found with antei, and the browser tooling work it's built on:

| Where | What | Status |
|---|---|---|
| [grafana/grafana #141206](https://github.com/grafana/grafana/pull/141206) | flaky-test fix found by antei (opened by teammate Raghav) | merged |
| [calcom/cal.diy #30824](https://github.com/calcom/cal.diy/pull/30824) | three un-awaited Playwright actions | in review |
| [element-hq/element-web #36423](https://github.com/element-hq/element-web/pull/36423) | two un-awaited actions in an e2e test | in review |
| [tldraw/tldraw #11972](https://github.com/tldraw/tldraw/issues/11972) | 13 un-awaited Playwright calls | reported |
| [documenso/documenso #3445](https://github.com/documenso/documenso/issues/3445) | ~26 needless `waitForTimeout` sleeps, found with Zeitaku (antei's first version) | reported |
| [microsoft/playwright #43459](https://github.com/microsoft/playwright/issues/43459) | codegen bug in multiline aria snapshots | fixed by the Playwright team in #43472 |
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer/pulls?q=is%3Apr+author%3Anancy6547+is%3Amerged) | 6 PRs: request interception `respond()`/`abort()` over CDP and BiDi, timezone and geolocation emulation | merged |
| [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp/pulls?q=is%3Apr+author%3Anancy6547+is%3Amerged) | 4 PRs: console values from CDP, unhandled rejection reasons, redirect chains | merged |

## Try it in your repo

```bash
npm i -D @nancys6549/antei
npx antei init                                   # what's likely flaky, the riskiest files and the next command
npx antei verify tests/checkout.spec.ts --repeat 20   # measure one spec with retries off (saved as "before")
# change the test, then run the same command again (saved as "after"): you get a verdict
```

No install needed for a first look: `npx @nancys6549/antei audit` in your repo (about 2 s). Note that `npx antei` works only after installing, because the unscoped name `antei` on npm isn't this package. To check antei works on your machine before touching your own tests, copy [`examples/starter`](examples/starter): one flaky test, no server, about 2 minutes from install to a verdict.

**If the first run doesn't work:**

| You see | What to do |
|---|---|
| `no Playwright spec files found` | Run it in your tests folder (`npx antei init e2e`). antei looks for `*.spec.*`, `*.test.*` and `*.e2e.*` files that import `@playwright/test`. |
| `not found: tests/x.spec.ts` | Paths are relative to the folder you run antei in. |
| `@playwright/test isn't installed` | `npm i -D @playwright/test && npx playwright install chromium` |
| `Playwright stopped before running any test` | The line under it is Playwright's own error (often a `--project` name that doesn't exist, or a config that fails to load). Nothing was saved. |
| `no test ran` | Check `test.skip` / `test.only` and the `--project` name. Nothing was saved, so your next run is still the "before". |

For scripts and CI, `antei audit --json` and `antei verify --json` print the same results as JSON ([docs/audit-json.md](docs/audit-json.md)).

Measured on Cal.com's open-source repo (64 spec files): install 0.7 s, `init` 0.6 s, no browser, nothing uploaded.

Want something to read or share instead of terminal output? `npx antei audit` writes a one-page Markdown report (`antei-first-look.md`): the 5 findings to start with and their code, a count per pattern, the riskiest files, how sure antei is, and what a code scan can't see. On Documenso (219 spec files) it takes about a second. Use `--no-offer` to leave out the paragraph about paid help.

**Where antei fits:** tools like Currents, Trunk, Datadog and BuildPulse watch your CI runs over time; antei works from the code and from targeted runs, before there's any history, and doesn't do suite-wide history or dashboards. Side-by-side, with links to their own docs: [docs/competitors.md](docs/competitors.md). Paid help with a fixed scope: [docs/pilot.md](docs/pilot.md).

## Measured on the demo project

`examples/demo` is a real Playwright project whose orders come from an API that answers in 200 to 1400 ms, and a test written the way many are: `waitForTimeout(800)`, then read the text.

| | Runs passed (10×, retries 0) |
|---|---|
| Before, normal run | **5 / 10**, flaky (with the project's `retries: 2`, CI would show green) |
| Before, `--stress` (API calls held back 0-1500 ms) | **0 / 10**, the race is now impossible to miss |
| After the fix (`await expect(...).toHaveText(...)`), `--stress` | **10 / 10** |

The scan found all three causes in milliseconds without launching a browser: the sleep, the `nth-child` locator, and `retries: 2`.

## Benchmark on real flaky tests

We took **349 commits where maintainers of 11 open-source projects fixed flaky Playwright tests** (Gutenberg, WooCommerce, Cal.diy, Documenso, n8n, Element and others) and ran antei on each test as it was *before* the fix. Full method, every miss and a rerun script: [docs/benchmark.md](docs/benchmark.md).

- **On 5 repos it was never tuned on** (Supabase, Grafana, Mattermost, Appsmith, Directus; scanner frozen before the run): when the fix was in the test code (sleeps, `networkidle`, `force`, missing `await`, read-once assertions), antei flagged the line the maintainers changed in **38 of 44 (86%)**. On the 11 repos the rules were tuned on: 51 of 53. Expect the lower number on new code.
- **Fresh benchmark, 1 Jan 2027** (antei 0.4.9 frozen, method written before collecting, 4 more repos never seen: AFFiNE, Strapi, Rocket.Chat, Ghost): **25 of 26** such fixes flagged. Only 39 of 512 (8%) of *all* flaky fixes there changed a pattern antei looks for, because most were logic or data changes a code scan can't see. Cases, caveats and commands are in [docs/benchmark-fresh.md](docs/benchmark-fresh.md).
- For missing `await`, `antei fix` wrote **the same line the maintainers wrote** in 6 of 6 tuning cases and 5 of 7 held-out ones.
- Across all real flaky fixes it flagged **10% (tuning) and 14% (held-out)**, because most real fixes change test logic or data, which no scanner can judge. That's what `race`, `replay` and `verify` are for.
- In 14 hand-checked cases: **8 found (2 partly), 4 missed, 2 over-counted by the script.**
- Speed: **median 1.5 ms per file (p95 8.5 ms)**; a whole repo's tests in about a second and under 170 MB.
- False positives: a random sample of 30 findings in today's code, checked by hand: **30 of 30** were the pattern claimed.

## Shadow mode: burn in checkout tests without placing real orders

You can't run a checkout test 10 times against staging if every run creates a real order, charges a test card or emails a customer. So those tests are the ones nobody burns in.

```ts
import { test, expect } from "@nancys6549/antei/test";   // instead of "@playwright/test"
```

```bash
npx antei verify tests/checkout.spec.ts --shadow
```

With `--shadow`, every page in the test gets a request guard (from [ejento](https://github.com/nancy6547/ejento), the same engine that stops AI browser agents from buying or deleting things). Requests to risky endpoints (checkout, payment, orders, delete, send, invite, refund, ...) get a realistic fake success, so the test runs its real flow; everything else, logins included, goes through untouched. Every faked request is recorded and shown in the report.

Measured on `examples/demo` (a checkout that creates an order on every click):

| | Runs passed | Real orders created on the server |
|---|---|---|
| `antei verify --repeat 10` | 10 / 10 | **10** |
| `antei verify --repeat 10 --shadow` | 10 / 10 | **0** (10 × `POST /api/orders` faked) |

**What shadow mode does not cover.** It is a convenience for burn-in runs, not a safety guarantee:

- Only requests the **browser page** makes are intercepted. Calls from the test's `request` fixture, from Node, or from your server to other services go through.
- Only POST, PUT, PATCH and DELETE requests whose **URL** matches a risky pattern are faked (the list is `DEFAULT_SHADOW_BLOCK` in `src/shadow/fixture.ts`). Everything else goes through, including a GraphQL mutation sent to `/graphql` and an endpoint with an unusual name. Add those to `ANTEI_SHADOW_BLOCK`.
- A request that is allowed can still cause side effects on your server.
- The fake response is a generic success. A test that checks the response body in detail may behave differently from production.

Use it against staging, not production, and check the list of faked requests in the report.

Tune what gets faked with `ANTEI_SHADOW_BLOCK` / `ANTEI_SHADOW_ALLOW` (comma-separated patterns). Without `--shadow` the import does nothing, so the same tests still run normally in CI. (`antei/shadow` still works as an alias.)

## Stress mode: make a flaky test fail now, not in a week

A test that fails 1 run in 20 takes a lot of reruns to catch. `--stress` holds every API call (fetch/XHR) back a random 0-1500 ms, so a test that only works when the server is fast fails within a few runs, and a properly written test still passes:

```bash
npx antei verify tests/orders.spec.ts --stress        # or --stress 3000 for a slower network
```

On the demo: 5/10 normally, **0/10 under stress** before the fix, **10/10 under stress** after it.

Stress finds tests that break when the **server is slow**, as on the demo. On 4 real flaky tests (3 in [tldraw](docs/real-app-tldraw.md), 1 in [Immich](docs/real-app-immich.md)) it reproduced the original failure **no more often than plain reruns** with retries off; none of the differences were significant. On Immich it also ran 3–4× slower and made 3 other tests fail without a confirmed cause. **Start with plain reruns** (`antei verify`), at 1 worker and at your CI's worker count (`--workers 4`): real flakes in those cases showed up only with 1 worker (2 cases) or only in parallel (1 case). Use `--stress` when a test depends on how fast API calls answer, and treat a failure that appears only under stress as a lead, not proof.

If your fixtures override Playwright's `page` (for example one page reused across tests), arm it yourself:

```ts
import { armPage } from "@nancys6549/antei/test";

page: async ({ workerPage }, use, testInfo) => {
  const disarm = await armPage(workerPage, testInfo);
  await use(workerPage);
  await disarm();
},
```

## Optional: AI fixes, proven and reviewed before they're kept

`antei fix <spec> --ai` asks an LLM to fix a flaky test, and treats the answer as a suggestion to test, not a fix:

```
ANTHROPIC_API_KEY=... npx antei fix tests/orders.spec.ts --ai      # or OPENAI_API_KEY

burn-in before: 10x, retries off, API calls slowed up to 1500 ms...   1/10 passed
attempt 1/3: rejected without running: it adds or lengthens a sleep: await page.waitForTimeout(3000);
attempt 2/3: safe to try; burn-in...                                   0/10 passed  (original restored)
attempt 3/3: safe to try; burn-in...                                   10/10 passed
  confirming on 10 fresh runs under the same conditions...             10/10  ->  SUPPORTED
SUPPORTED 1/10 → 10/10: an improvement this large happens by chance less than 0.1% of the time.
With 0 failures in 10 runs, the failure rate is likely below 26%, not zero.
proposed fix saved to .antei/proposed/orders.spec.ts for review.
cost: 3 attempt(s), 1739 tokens, 1.3 min of test runs
```

1. **antei's own safe fix goes first.** If adding missing `await`s is enough, no AI is called.
2. **Unsafe answers are rejected before running**: removed or renamed tests, fewer assertions, new or longer sleeps, `skip`/`fixme`/retries, raised timeouts, code that doesn't parse, or more antei findings than before. Those are the ways a "fix" turns a test green without making it correct.
3. **Selection, then fresh confirmation.** A candidate must pass every run of a stressed burn-in, then a separate set of fresh runs under the same conditions decides the verdict, because the run that picked it is biased in its favour.
4. **You approve.** The fix and its diff are saved in `.antei/proposed/`. Nothing changes in your test unless you rerun with `--apply`, and even then only with a SUPPORTED verdict. The original is kept in `.antei/backup/`.
5. **Measured over time:** every attempt is logged to `.antei/ai-fix-log.jsonl` (verdict, applied or not, tokens, test minutes), so accepted fixes, regressions and cost per accepted fix can be counted.

Your key stays on your machine; antei sends the test file, its findings and its error messages to the provider you choose (`ANTEI_AI_MODEL` picks the model). The run above uses three prepared answers on the demo to show each check working. **How good real models are at this hasn't been measured yet.**

## Verdicts, not "fixed"

`verify` groups failures by error signature (the error, the locator, and what was received). In all 3 tldraw cases, failures with other causes were mixed in with the documented flake, and in one case they kept failing after the maintainers' real fix. If the after run fails in a way the before run didn't, antei says so, so you don't credit or blame a fix for a different problem. Before and after runs with different `--workers` counts get INCONCLUSIVE.

Every before/after comparison ends in **SUPPORTED**, **INCONCLUSIVE** or **REJECTED**, with sample sizes and an uncertainty range:

- SUPPORTED: the fixed test did better than chance would explain (one-sided Fisher exact test, p < 0.05) and had no failures. antei still says how high the failure rate could be: 0 failures in 10 runs means "likely below 26%", not zero.
- INCONCLUSIVE: too few runs to tell (8/10 → 10/10 is p = 0.24; antei says how many runs would settle it), the original never failed, or the two runs weren't under the same conditions (stress, shadow, replay).
- REJECTED: no better than the original, with enough runs that a real fix would have shown up, or clearly worse. 3/6 → 3/6 is INCONCLUSIVE (too few runs to tell), not REJECTED.

## Race mode: find which API answer arriving first breaks the test

Some flaky tests fail only when two responses come back in an unlucky order, like the cart loading before the user's currency. Reruns almost never catch that. `antei race` holds every API response and releases them in orders it picks, then shrinks the failure down to one sentence:

```
npx antei race tests/cart.spec.ts

● cart shows the total in the user's currency
  RACE FOUND fails when /api/cart arrives before /api/user
  first failure on run 4; minimal order fails 5/5

repro test that fails every time (needs only @playwright/test): tests/cart.race-repro.spec.ts
```

On the demo cart page, **20 normal runs all passed** with the bug hidden. `antei race` found it **on run 4**, and the generated repro failed **5/5**. You can attach the repro to a bug report and anyone can see the bug, no antei needed.

## Replay mode: recorded responses instead of flaky third-party calls, with secrets scrubbed

A test that calls a payments, auth or rates API fails whenever that API is slow or down. `antei replay record` runs the test once against the real APIs and saves the responses next to the spec, **scrubbing tokens, cookies, auth headers, JWTs, API keys, emails and card numbers before anything is written to disk**:

```
npx antei replay record tests/pricing.spec.ts
✓ pricing converts USD to INR  1 response(s) → tests/__recordings__/pricing--pricing-converts-usd-to-inr.json
  scrubbed: 1 request auth (never saved), 1 url secret param, 1 email, 2 secret field

npx antei verify tests/pricing.spec.ts --replay
npx antei replay check        # in CI: fails if any recording still contains a secret
```

On the demo pricing page (its rates API returns 503 about 30% of the time): **6/10 runs passed live, 10/10 with replay** (p = 0.04 with 10 runs each, so only just past chance), **and 3.7x faster** (27.6 s → 7.5 s). The recording keeps the data the test needs (`"inr": 83.5`) and has `[REDACTED]` where the key, token and email were.

## History: the same test, run after run

Add `--record` to any `verify` and the result is appended to `.antei/history.jsonl`, one line per run. Each line holds:
- the commit, and whether the spec had uncommitted edits
- the conditions (workers, stress, shadow, replay)
- pass and fail counts, failure signatures and time per test

Nothing leaves your machine. Commit the file if your team wants a shared record, or add it to `.gitignore`.

```bash
npx antei verify tests/status.spec.ts --repeat 20 --record              # before
npx antei verify tests/status.spec.ts --repeat 20 --workers 4 --record  # same commit, CI-like parallelism
# fix the test, then the same two commands again
npx antei history                       # every recorded run per test, latest vs previous matching run, recurring failures
npx antei history status --md pr.md     # the same for one test, as Markdown for the PR
npx antei history --json                # for scripts
npx antei verify tests/status.spec.ts -g "status becomes ready" --repeat 20 --record   # one test only
```

This is what it printed for `examples/starter` (one flaky test, fixed between the 2nd and 3rd run):

```
| When (UTC)       | Commit                  | Conditions | Passed | 95% range |
| 2026-12-28 10:05 | `92bfd20`               | workers=1  | 10/20  | 30%–70%   |
| 2026-12-28 10:05 | `92bfd20`               | workers=4  | 9/20   | 26%–66%   |
| 2026-12-28 10:05 | `92bfd20` (spec edited) | workers=1  | 20/20  | 84%–100%  |
| 2026-12-28 10:05 | `fc987d0`               | workers=4  | 20/20  | 84%–100%  |

Latest run vs the previous workers=4 run (`92bfd20`, 2026-12-28 10:05): **SUPPORTED**: 9/20 → 20/20 …
Recurring failures (seen in 2+ recorded runs):
- 21× in 2 runs: `expect(received).toBe(expected) … Received: "Loading..."`
```

**How to read it:**
- **Only matching runs are compared.** Runs with different workers, stress, shadow or replay settings are never compared; antei says which setting differs.
- **Two comparisons.** The latest run is compared with the previous matching run, and, once that one was clean too, with the last matching run that had failures, which is usually the before-the-fix run.
- **The range column is the honesty.** 20/20 means the pass rate is likely somewhere between 84% and 100%, not exactly 100%, and 0 failures doesn't mean it never fails.
- **Small samples stay INCONCLUSIVE.** If the runs are too small to tell, the verdict is INCONCLUSIVE with a suggested `--repeat`.
- **Recurring failures** are failure signatures seen in 2 or more recorded runs. Each one says whether the latest run still saw it. A failure missing from the latest run isn't proven gone, just not seen in that many runs. They're a lead, not a diagnosis.
- **Time**: each run shows its total test time, and each test shows recorded runs, test runs and test time in total.
- **What it doesn't track:** the browser version, the app's own version, or CI machine load. If those changed between runs, a difference can come from them rather than from the test.

## Workspace in your browser: `antei ui`

```
npx @nancys6549/antei ui
```

Opens a local workspace at `http://127.0.0.1:4747` for the project in the current folder: findings with the source line highlighted, the safe fix as a diff, saved runs with their before/after verdict, and recorded history. It only reads: fixes are applied with `antei fix --apply` in your terminal. It listens on 127.0.0.1 only and never serves files outside the project. `Ctrl+K` searches, `1`–`5` switch views, `j`/`k` step through findings.

## Compare two revisions: `antei compare`

Run the same specs on a base revision and on your working tree, under the same conditions, and compare each test:

```bash
npx antei compare origin/main tests/checkout.spec.ts --repeat 20               # base vs your working tree
npx antei compare v1.2.0 tests/checkout.spec.ts --head main --repeat 20        # any two revisions
npx antei compare origin/main tests/checkout.spec.ts --record --md pr.md       # keep both runs in history, write PR text
```

- The base revision is checked out into a temporary git worktree, so **your files and uncommitted changes are never touched**. The worktree is removed afterwards, including after Ctrl+C.
- Each test is marked **improved / worse / no clear change**, with both pass counts, test time, and which failure signatures disappeared or appeared.
- `--html report.html` writes a **fix confidence report** for the PR: pass rates with 95% ranges, failure signatures gone or new, test time, matched conditions, and a next step per test. It's one file with no scripts and nothing loaded from the network.
- `--max-minutes 10` keeps the whole comparison within a time budget. antei times 3 runs first, then sizes the rest from timing only (never from results), and says when it had to run fewer than you asked. `--ci-cost-per-minute 0.008` prints an estimate of the test-time cost.
- `--fail-on-regression` (opt-in) exits 1 when a test is clearly worse on head. "No clear change" never fails.
- For CI, see `docs/github-actions-compare.md`. It has an example workflow that keeps history between runs.
- **Limits:** both sides share your `node_modules`, run one after the other on the same machine, and only specs that exist on both sides can be compared.

## Prove it: one strict gate for the PR

```
npx antei prove tests/orders.spec.ts
1/2 burn-in: 10x, retries 0, every API call slowed up to 1500 ms...   10/10 runs passed
2/2 race hunt: trying response orders on every test...                 no race
FLAKE-PROOF  proof ca91a61db215a3d4
```

`prove` writes `.antei/proof.json`, a receipt with the sha256 of every spec it covers, and `.antei/proof.md` to paste into the PR. `antei prove --check` fails if the test was edited after it was proven, or if the receipt was changed. Set `ANTEI_SIGNING_KEY` as a CI secret and the receipt is HMAC-signed, so nobody can hand-edit a "proven" result.

On the demo cart page, the burn-in passed 5/5 **even under stress**, so a rerun-based tool would call it fine. The race hunt still found the bug, so the verdict was **NOT PROVEN** and the reason said `/api/cart before /api/user`.

## Quarantine with an expiry date

Sometimes a flaky test has to stop blocking merges before someone can fix it. Quarantine it with an owner, a reason and an end date (max 30 days):

```bash
npx antei quarantine add "checkout › pays" --reason "stripe sandbox 502s" --owner nancy --days 14
npx antei quarantine list
npx antei quarantine check     # in CI: fails once an entry has expired
```

Tests imported from `antei/test` are skipped while quarantined, with the reason in the report. When the date passes they run again and `quarantine check` fails CI until the test is fixed or re-parked with a new reason, so a parked test can't be forgotten. The list lives in `.antei/quarantine.json`; commit it (if you ignore `.antei/`, add `!.antei/quarantine.json`).

## On real projects

Run on the Playwright suites of Documenso, Cal.com, Novu, Formbricks, Twenty, Immich, Dub and n8n: [docs/oss-scan-2026-12.md](docs/oss-scan-2026-12.md). Highlights: **61** replaceable sleeps in Documenso, **3 real un-awaited actions** in Cal.com (hand-checked), and 13 Playwright configs that retry failed tests on CI. Each scan took under a second.

## Use it

```bash
npm i -D @nancys6549/antei     # then every command below is just `npx antei ...`
npx antei init                 # detect your setup, scan, print a scorecard and the next command
npx antei scan tests/          # sub-second static scan, no browser   (--json for CI, --experimental for unproven rules)
npx antei fix tests/           # see fixes as a diff
npx antei fix tests/ --apply   # write only the provably safe ones
npx antei verify tests/cart.spec.ts            # run it 10x, retries off: saved as "before"
# ...fix the test...
npx antei verify tests/cart.spec.ts            # saved as "after"
npx antei report               # flake-proof.html: before -> after, root cause, PR badge
npx antei ci --fail-on high    # PR check: only issues this branch adds
npx antei race tests/cart.spec.ts              # find the API response order that breaks it
npx antei replay record tests/pricing.spec.ts  # record APIs once, secrets scrubbed
npx antei verify tests/pricing.spec.ts --replay
npx antei prove tests/cart.spec.ts             # burn-in + race hunt + signed receipt
npx antei fix tests/orders.spec.ts --ai        # LLM proposes a fix; kept only if it passes every run
npx antei verify tests/checkout.spec.ts --shadow   # same, but risky requests are faked (see below)
npx antei verify tests/orders.spec.ts --stress     # slow every API call to expose timing races
npx antei quarantine add "test title" --reason "..." --days 14
```

## In your editor: ESLint plugin

The same checks while you type, with `eslint --fix` adding missing `await`s:

```js
// eslint.config.js
const antei = require("@nancys6549/antei/eslint");
module.exports = [antei.configs.recommended];
```

```
tests/cart.spec.ts
   5:9  error    waitForTimeout(2000): wait for the element, URL or response you need instead   antei/hard-sleep
   6:3  error    page.getByRole("button", { name: "Pay" }).click(...) is not awaited           antei/missing-await
   7:3  error    expect(...).toBeVisible() is not awaited, so it never waits                    antei/missing-await
   8:3  error    expect(await page.locator(".item").count()).toBe(...) checks once              antei/non-retrying-assert
```

For `.ts` specs it uses your project's `@typescript-eslint/parser`.

## Check every pull request

Add this workflow and every PR gets a summary of the flake-prone patterns **it adds** (old debt in the same files isn't blamed on the PR):

```yaml
# .github/workflows/flake-check.yml
name: flake check
on: pull_request
jobs:
  antei:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0          # antei compares against the base branch
      - uses: nancy6547/antei@main
        with:
          fail-on: high           # or "none" to only report
```

Each new finding also shows on its line in the PR's **Files changed** tab (as a GitHub annotation), and the full table goes in the job summary. PRs that only touch old debt, or no tests at all, pass. Tested on a sample repo: a PR adding 4 patterns failed the check in 2 s; a clean PR and a docs-only PR passed.

Locally: `npx antei ci --base origin/main --fail-on high`.

## What it finds

| Rule | Why it's flaky | Auto-fix |
|---|---|---|
| Hard-coded sleep (`waitForTimeout`) | too short on a slow runner, too long everywhere else. Sleeps that guard a "should NOT happen" check are recognised and left alone | suggestion |
| Action not awaited | the next line runs before the click/fill finishes; its error is lost | **yes**, adds `await` |
| Brittle locator | XPath, `nth-child`, long CSS chains, generated class names break on layout or build changes | suggestion |
| `networkidle` | analytics, polling and websockets keep the network busy | suggestion |
| `force: true` | clicks elements a real user couldn't | suggestion |
| `retries > 0` in config | a test failing 1 in 3 looks green | report only |

`--apply` only ever adds a missing `await` inside an async function. Everything else is a suggestion, because the right replacement depends on what the test is waiting for. antei never rewrites a locator or an assertion for you.

## How `verify` works

It runs only the specs you name with `--repeat-each=N --retries=0 --workers=1`, reads Playwright's JSON report, counts passes per test across every repeat, and sorts each failure into a bucket from its error message:

`timing` · `api_race` · `shared_state` · `external_network` · `visual_env` · `locator`

Runs are saved in `.antei/before.json` and `.antei/after.json`; `antei report` turns them into a single HTML file with no external scripts, so it opens anywhere and is safe to attach to a PR.

## Develop

```bash
npm install
npm test        # builds, then 48 unit tests (scanner, fixer, classifier, report, PR check, quarantine, race, redaction, proof, ESLint, AI-fix guard, statistics)
```

End to end on the demo: `npm run build`, then `cd examples/demo && npm install --install-links && npx playwright install chromium && cd ../..`, then `node dist/cli.js verify examples/demo/tests/orders.spec.ts` (flaky test) `--stress` to expose it faster, or `node dist/cli.js verify examples/demo/tests/checkout.spec.ts --shadow` (shadow mode). `--install-links` copies antei into the demo instead of linking it, so Playwright isn't loaded twice.

## Built from

[Zeitaku](https://github.com/nancy6547/zeitaku) (sleep detection and fixes), [Junban](https://github.com/nancy6547/junban) (`antei race`: response-order races and repro tests), [Saisei](https://github.com/nancy6547/saisei) (`antei replay`: record, scrub, replay) and [ejento](https://github.com/nancy6547/ejento) (shadow and stress modes).

## License

MIT · Nancy Singh
