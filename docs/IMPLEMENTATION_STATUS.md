# antei implementation status

Checked against the code at 0.4.9 plus the unreleased `antei ui` work, 1 January 2027. "Evidence" names the module and the test that covers it. Statuses: **Verified** (tested and run on a real project), **Implemented, unverified**, **Partial**, **Planned**, **Blocked**.

## Capabilities

| Capability | Existing implementation | Evidence | Status | Gap |
|---|---|---|---|---|
| Project detection | `files.ts`: `findSpecs`, `findConfig`, `findConfigsWithin`; `ui/server.ts`: `projectInfo` (package name, Playwright version, git commit, whether specs import `@nancys6549/antei/test`) | `test/onboarding.test.js`, `test/ui.test.js` | Verified | Monorepos with several configs are listed but not separated into projects |
| Static audit | `scan.ts` (AST rules, page-object helper index), `firstlook.ts` (`audit`) | `test/scan.test.js`, `test/firstlook.test.js`; benchmark 25/26 fresh, 39/44 held-out | Verified | Sees test code only: 8% of all flaky fixes in the fresh repos were this kind |
| Safe automatic fixes | `fix.ts`: adds a missing `await` only; other findings get suggestions | `test/fix.test.js` | Verified | — |
| AI-assisted fix | `aifix.ts`: provider key from env, rejects removed tests, sleeps, retries, skips; applies only a SUPPORTED fix | `test/aifix.test.js` | Verified in tests, not on a real customer suite | CLI only. No context preview before sending |
| Verify (retries off, repeated runs) | `verify.ts`: `runVerify`, failure buckets and signatures, `--workers`, `--record` | `test/verify.test.js`, `test/signature.test.js`; demo 5/12 → 12/12 SUPPORTED on 1 Jan 2027 | Verified | — |
| Verdicts and statistics | `stats.ts`: Fisher one-sided, Wilson intervals, `runsNeeded`, upper bound on failure rate | `test/stats.test.js` | Verified | — |
| Compare two revisions | `compare.ts`: temporary worktree, same conditions, budget, CI cost, `--html` (`compareReport.ts`) | `test/compare.test.js` | Verified | — |
| History | `history.ts`: `.antei/history.jsonl`, conditions matching, recurring signatures | `test/history.test.js` | Verified | Local only; no shared history |
| Stress / shadow / replay / race | `guard/` (CDP interceptor), `shadow/fixture.ts`, `replay/`, `race/` | `test/race.test.js`, `test/redact.test.js`, `test/shadow-policy.test.js` | Verified | On 4 real-app flaky tests, `--stress` didn't reproduce more often than plain reruns |
| Proof gate | `proof.ts` (`prove`, HMAC-signed receipt, `--check`) | `test/proof.test.js` | Verified | — |
| PR check and quarantine | `ci.ts`, `quarantine.ts`, `action.yml`, `examples/github-actions/` | `test/ci.test.js`, `test/quarantine.test.js` | Verified | — |
| **Workspace UI (`antei ui`)** | `src/ui/server.ts` (read-only JSON over the modules above), `ui/index.html` | `test/ui.test.js` (9 tests); screenshots on the demo project with real runs | Verified on Linux | Not yet run on Windows. Read-only by design |
| Live runs in the UI | — | — | Planned | Needs a job runner with cancel; CLI covers it today |
| Browser debugger (trace viewer) | Playwright's own `show-trace` | — | Planned | Needs traces collected by `verify` (`--trace on-first-failure`) and a viewer |
| AI fix review in the UI | `aifix.ts` exists | — | Planned | Needs context preview, accept/reject/rollback in the UI |
| Self-healing locators | — | — | Planned | Not built. Would be a proposed change with review, never automatic |
| Hosted history / cloud execution | — | — | Planned | Only when a customer needs a shared view or pays for compute |

## Workspace UI: security model

- Binds to `127.0.0.1` only. Requests whose `Host` header isn't `127.0.0.1`, `localhost` or `[::1]` get 403 (DNS-rebinding protection).
- GET only. No endpoint writes files or runs tests.
- `/api/source` resolves real paths and refuses anything outside the project folder, including symlinks that point out.
- No external requests from the page: no fonts, scripts or analytics.

## Next work, in order

1. Run `antei ui` on Windows and on one real open-source suite, and fix what breaks.
2. Browser debugger: collect a trace for failing runs in `verify` and show its steps in the UI, with a link to Playwright's trace viewer.
3. Live runs with cancel, reusing `runVerify` in a child process.
4. Fix review actions (apply, roll back) behind an explicit confirmation.
