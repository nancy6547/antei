const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scanSource, scanConfig, brittleReason, riskScore } = require("../dist");

const rules = (code) => scanSource(code).map((f) => f.rule);

test("finds a replaceable waitForTimeout with line number", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.click('#go');\n  await page.waitForTimeout(2000);\n});`);
  const s = f.find((x) => x.rule === "hard-sleep");
  assert.ok(s);
  assert.equal(s.line, 3);
  assert.equal(s.intentional, false);
});

test("leaves a sleep that guards a negative check alone", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.waitForTimeout(500);\n  await expect(page.locator('.toast')).toBeHidden();\n});`);
  assert.equal(f.find((x) => x.rule === "hard-sleep").intentional, true);
});

test("ignores waitForTimeout in comments and strings", () => {
  assert.deepEqual(rules(`// page.waitForTimeout(100)\nconst s = "page.waitForTimeout(5)";`), []);
});

test("flags missing await on actions, not on awaited / returned / Promise.all ones", () => {
  const code = `test('a', async ({ page }) => {
  page.click('#a');
  await page.click('#b');
  await Promise.all([page.waitForResponse('**/x'), page.click('#c')]);
  const p = page.goto('/');
  await page.getByRole('button').click();
  page.getByRole('link').click();
});`;
  const missing = scanSource(code).filter((f) => f.rule === "missing-await").map((f) => f.line);
  assert.deepEqual(missing, [2, 7]);
});

test("flags brittle locators and passes good ones", () => {
  assert.match(brittleReason("//div[@id='x']/span"), /XPath/);
  assert.match(brittleReason("ul > li:nth-child(3) a"), /nth-child/);
  assert.match(brittleReason(".css-1a2b3c4 button"), /generated/);
  assert.match(brittleReason("div > div > section > button"), /long CSS chain/);
  assert.equal(brittleReason("[data-testid=save]"), null);
  assert.equal(brittleReason("#login"), null);
  assert.ok(rules(`await page.locator("//button[2]").click();`).includes("brittle-locator"));
});

test("flags networkidle and force: true", () => {
  const r = rules(`await page.waitForLoadState('networkidle');\nawait page.goto('/', { waitUntil: 'networkidle' });\nawait btn.click({ force: true });`);
  assert.equal(r.filter((x) => x === "networkidle").length, 2);
  assert.ok(r.includes("force-click"));
});

test("flags retries > 0 in config, not retries: 0", () => {
  assert.equal(scanConfig(`export default defineConfig({ retries: process.env.CI ? 2 : 0 })`, "playwright.config.ts").length, 1);
  assert.equal(scanConfig(`export default defineConfig({ retries: 0 })`, "playwright.config.ts").length, 0);
});

test("risk score ignores intentional sleeps and caps at 100", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.waitForTimeout(500);\n  await expect(page.locator('.t')).toBeHidden();\n});`);
  assert.equal(riskScore(f), 0);
  const many = Array.from({ length: 20 }, (_, i) => `  await page.waitForTimeout(${i});`).join("\n");
  assert.equal(riskScore(scanSource(`test('a', async ({ page }) => {\n${many}\n});`)), 100);
});

test("scans a 2,000-line spec in well under a second", () => {
  const body = Array.from({ length: 2000 }, (_, i) => `  await page.click('#b${i}');`).join("\n");
  const t0 = Date.now();
  scanSource(`test('a', async ({ page }) => {\n${body}\n});`);
  assert.ok(Date.now() - t0 < 1000);
});

test("a promise stored through a ternary is not a missing await", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  const r = cond ? page.waitForResponse('**/x') : undefined;\n  await r;\n});`);
  assert.equal(f.filter((x) => x.rule === "missing-await").length, 0);
});

test("locator.fill(text) and comma lists are not brittle locators", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.getByLabel('Reason').fill('Sent too many documents, checked by support');\n  await page.locator('main h1, main h2, main p').first().click();\n  await page.locator('[data-testid=x] button:has-text("Connect Apple Calendar now")').click();\n});`);
  assert.equal(f.filter((x) => x.rule === "brittle-locator").length, 0);
});

test("flags un-awaited web-first assertions and locator.waitFor, not sync expects", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  page.getByTestId("list").waitFor();
  expect(page.getByRole("button")).toBeVisible();
  await expect(page.locator("a")).toHaveText("b");
  expect(1).toBe(1);
});`;
  const f = scanSource(code).filter((x) => x.rule === "missing-await").map((x) => x.line);
  assert.deepStrictEqual(f, [2, 3]);
});

test("flags assertions that read the page once, not web-first ones or plain values", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  expect(await page.locator(".team").count()).toEqual(0);
  expect(await page.getByRole("dialog").isVisible()).toBe(true);
  await expect(page.locator("a")).toHaveCount(0);
  expect(await helper()).toBe(1);
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [2, 3]);
});

test("hand-written class names are not 'generated'; build hashes are", () => {
  const { brittleReason } = require("../dist/scan");
  assert.strictEqual(brittleReason(".mx_EventTile_line"), null);
  assert.strictEqual(brittleReason(".card__title"), null);
  assert.strictEqual(brittleReason(".css-1x9f2a"), "generated class name");
  assert.strictEqual(brittleReason(".Button_root__x7Yq2"), "generated class name");
});

test("force: true in an API call's data and DB counts are not flagged", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page, request }) => {
  await request.delete("/api/orders/1", { data: { force: true } });
  await page.getByRole("button").click({ force: true });
  expect(await prisma.invite.count({ where: { email } })).toBe(0);
  expect(await page.locator("li").count()).toBe(3);
});`;
  const f = scanSource(code);
  assert.deepStrictEqual(f.filter((x) => x.rule === "force-click").map((x) => x.line), [3]);
  assert.deepStrictEqual(f.filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [5]);
});

test("a value read once into a variable and then asserted is flagged; other uses are not", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  const count = await items.count();
  expect(count).toBe(3);
  const theme = await page.evaluate(() => localStorage.getItem("t"));
  expect(theme).toBe("dark");
  const n = await page.locator("li").count();
  for (let i = 0; i < n; i++) await page.locator("li").nth(i).click();
  const rows = await prisma.user.count({ where: {} });
  expect(rows).toBe(1);
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [2, 4]);
});

test("negative checks and fetch calls through the page are not read-once problems", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  const title = await page.title();
  expect(title).not.toBe("hacked");
  const status = await page.evaluate(async () => (await fetch("/api")).status);
  expect(status).toBe(200);
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "non-retrying-assert"), []);
});

test("a stale value asserted inside toPass() or a loop is still flagged", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  const date = await row.locator(".cell").textContent();
  await expect(() => {
    expect(date).toContain("6:00 PM");
  }).toPass();
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [2]);
});

test("hand-rolled sleeps (experimental) and un-awaited page.close() are flagged; other setTimeouts are not", () => {
  process.env.ANTEI_EXPERIMENTAL = "1";
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  await new Promise((r) => setTimeout(r, 2000));
  await new Promise((r) => setTimeout(() => r(compute()), 10));
  page.close();
  const t = setTimeout(cb, 100);
  await new Promise((r) => setTimeout(r, 500));
  await expect(spy).not.toHaveBeenCalled();
});`;
  const f = scanSource(code);
  assert.deepStrictEqual(f.filter((x) => x.rule === "hard-sleep" && !x.intentional).map((x) => x.line), [2]);
  assert.deepStrictEqual(f.filter((x) => x.rule === "hard-sleep" && x.intentional).map((x) => x.line), [6]);
  assert.deepStrictEqual(f.filter((x) => x.rule === "missing-await").map((x) => x.line), [4]);
});

test("a sleep that delays a mocked response, or waits for a computed time, is deliberate", () => {
  process.env.ANTEI_EXPERIMENTAL = "1";
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  await page.route("**/api", async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await new Promise((r) => setTimeout(r, msLeft + 100));
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "hard-sleep" && !x.intentional), []);
});

test("experimental rules are off by default", () => {
  delete process.env.ANTEI_EXPERIMENTAL;
  const { scanSource } = require("../dist/scan");
  assert.deepStrictEqual(scanSource(`test("x", async () => { await new Promise((r) => setTimeout(r, 2000)); });`), []);
});

test("an action started on purpose and then observed is not a missing await", () => {
  const { scanSource } = require("../dist/scan");
  const { fixSource } = require("../dist/fix");
  const code = `test("x", async ({ page }) => {
  // Intentionally pass a URL that will not load
  page.goto("/broken");
  const url = await new Promise((r) => page.on("requestfailed", (q) => r(q.url())));
  page.click("#a");
  const req = page.waitForRequest("**/api");
  page.click("#b");
  await req;
});`;
  const f = scanSource(code).filter((x) => x.rule === "missing-await");
  assert.deepStrictEqual(f.filter((x) => !x.intentional).map((x) => x.line), [5, 7]);
  assert.ok(!fixSource(code).fixed.includes('await page.goto("/broken")'));
});

test("experimental: a helper that reads the page once is flagged only with ANTEI_EXPERIMENTAL", () => {
  const code = [
    'import { test, expect } from "@playwright/test";',
    'test("a", async ({ page }) => {',
    '  expect(await getState(page)).toMatchObject({ path: "select.brushing" });',
    '  await expect.poll(() => getState(page)).toMatchObject({ path: "x" });',
    '  await expect(async () => { expect(await getState(page)).toBe(1); }).toPass();',
    '  expect(await getState(page)).not.toBe(2);',
    '  expect(await sum(1, 2)).toBe(3);',
    "});",
  ].join("\n");
  const helper = (fs) => fs.filter((f) => /through a helper/.test(f.message)).map((f) => f.line);
  assert.deepStrictEqual(helper(scanSource(code, "x.spec.ts")), []);
  process.env.ANTEI_EXPERIMENTAL = "1";
  try { assert.deepStrictEqual(helper(scanSource(code, "x.spec.ts")), [3]); } finally { delete process.env.ANTEI_EXPERIMENTAL; }
});

test("a read inside a toPass() or expect.poll() block is fresh on every attempt, so it isn't flagged", () => {
  const { scanSource } = require("../dist/scan");
  const code = `test("x", async ({ page }) => {
  await expect(async () => {
    expect(await page.locator(".row").count()).toBeGreaterThan(1);
  }).toPass();
  await expect(async () => {
    const t = await page.locator("#s").textContent();
    expect(t).toBe("Ready");
  }).toPass();
  await expect.poll(async () => {
    const n = await page.locator(".row").count();
    expect(n).toBe(2);
    return n;
  }).toBe(2);
  expect(await page.locator(".row").count()).toBe(3);
});`;
  assert.deepStrictEqual(scanSource(code).filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [14]);
});

test("a read right after a page-object helper that waits for the page is not flagged; a non-waiting helper keeps it", () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const { scanFiles } = require("../dist/scan");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "antei-po-"));
  fs.mkdirSync(path.join(d, "pages")); fs.mkdirSync(path.join(d, "tests"));
  fs.writeFileSync(path.join(d, "playwright.config.ts"), "export default {};\n");
  // n8n's shape: search() fills, then waits through two other methods of the same class
  fs.writeFileSync(path.join(d, "pages", "Table.ts"), `export class Table {
  constructor(private page) {}
  getRows() { return this.page.locator(".row"); }
  waitForRowsResponse(pred) { return this.page.waitForResponse((r) => pred(new URL(r.url()))); }
  async waitForRowsRendered(resp) { await resp; await this.getRows().first().waitFor(); }
  async search(q) {
    const resp = this.waitForRowsResponse((u) => u.searchParams.get("search") === q);
    await this.page.fill("#search", q);
    await this.waitForRowsRendered(resp);
  }
  async typeOnly(q) { await this.page.fill("#search", q); }
}
`);
  fs.writeFileSync(path.join(d, "tests", "t.spec.ts"), `import { test, expect } from "@playwright/test";
test("x", async ({ page }) => {
  const table = new Table(page);
  await table.search("a");
  const n = await table.getRows().count();
  expect(n).toBeGreaterThan(1);
  await table.search("b");
  expect(await table.getRows().count()).toBe(1);
  await table.typeOnly("c");
  const m = await table.getRows().count();
  expect(m).toBe(2);
  await page.click("#go");
  expect(await page.locator(".row").count()).toBe(3);
});
`);
  const res = scanFiles([path.join(d, "tests", "t.spec.ts")], path.join(d, "playwright.config.ts"));
  const lines = res.files[0].findings.filter((x) => x.rule === "non-retrying-assert").map((x) => x.line);
  assert.deepStrictEqual(lines, [10, 13]);
});

test("a helper name defined twice, once without a wait, does not hide the finding", () => {
  const { buildHelperIndex } = require("../dist/scan");
  const fs = require("fs"), os = require("os"), path = require("path");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "antei-po2-"));
  fs.writeFileSync(path.join(d, "a.ts"), "class A { async search(q) { await this.page.fill('#s', q); await this.page.waitForResponse('**/rows'); } }\n");
  fs.writeFileSync(path.join(d, "b.ts"), "class B { async search(q) { await this.page.fill('#s', q); } }\n");
  const idx = buildHelperIndex([path.join(d, "a.ts"), path.join(d, "b.ts")]);
  assert.strictEqual(idx.byName.get("search"), false);
  assert.strictEqual(buildHelperIndex([path.join(d, "a.ts")]).byName.get("search"), true);
  assert.strictEqual(idx.byClass.get("A.search"), true);
  assert.strictEqual(idx.byClass.get("B.search"), false);
});

test("same method name in two page objects: the call resolves to its own class (n8n's search())", () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const { scanFiles } = require("../dist/scan");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "antei-po3-"));
  fs.mkdirSync(path.join(d, "pages")); fs.mkdirSync(path.join(d, "tests"));
  fs.writeFileSync(path.join(d, "playwright.config.ts"), "export default {};\n");
  fs.writeFileSync(path.join(d, "pages", "pages.ts"), `export class DataTableDetails {
  async search(q) { await this.page.fill("#s", q); await this.page.waitForResponse("**/rows"); }
}
export class CredentialsPage {
  async search(q) { await this.page.fill("#s", q); }
}
export class App {
  readonly dataTableDetails: DataTableDetails;
  readonly credentials: CredentialsPage;
}
`);
  fs.writeFileSync(path.join(d, "tests", "t.spec.ts"), `import { test, expect } from "@playwright/test";
test("x", async ({ app, page }) => {
  await app.dataTableDetails.search("a");
  const n = await page.locator(".row").count();
  expect(n).toBeGreaterThan(1);
  await app.credentials.search("b");
  const m = await page.locator(".row").count();
  expect(m).toBe(1);
});
`);
  const res = scanFiles([path.join(d, "tests", "t.spec.ts")], path.join(d, "playwright.config.ts"));
  assert.deepStrictEqual(res.files[0].findings.filter((x) => x.rule === "non-retrying-assert").map((x) => x.line), [7]);
});

test("a sleep with a comment saying it's deliberate is left alone", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.click('#go');\n  await page.waitForTimeout(SETTLE_MS); // NOSONAR -- asserting the absence of auto-progress requires outwaiting its window\n  await expect(page.locator('.card')).toBeVisible();\n});`);
  const s = f.find((x) => x.rule === "hard-sleep");
  assert.equal(s.intentional, true);
  assert.equal(s.severity, "low");
});

test("a lint disable or 'to prevent timeouts' comment does not excuse a sleep", () => {
  for (const c of ["// eslint-disable-next-line playwright/no-wait-for-timeout", "// To prevent early timeouts", "// Wait for debounce"]) {
    const f = scanSource(`test('a', async ({ page }) => {\n  await page.click('#go');\n  ${c}\n  await page.waitForTimeout(1000);\n  await expect(page.locator('.x')).toBeVisible();\n});`);
    assert.equal(f.find((x) => x.rule === "hard-sleep").intentional, false, c);
  }
});

test("a sleep before a 'nothing changed' check is left alone", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  const still = await frame(page);\n  await page.mouse.move(20, 20);\n  await page.waitForTimeout(300);\n  expect(await frame(page)).toBe(still);\n});`);
  const s = f.find((x) => x.rule === "hard-sleep");
  assert.equal(s.intentional, true);
  assert.match(s.message, /nothing changed/);
});

test("comparing to a value not captured before the sleep is still flagged", () => {
  const f = scanSource(`test('a', async ({ page }) => {\n  await page.click('#go');\n  await page.waitForTimeout(300);\n  expect(await page.title()).toBe(expectedTitle);\n});`);
  assert.equal(f.find((x) => x.rule === "hard-sleep").intentional, false);
});
