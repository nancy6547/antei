const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { startUi, safePath } = require("../dist/ui/server");

const demo = path.join(__dirname, "..", "examples", "demo");

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "antei-ui-"));
  fs.cpSync(path.join(demo, "tests"), path.join(dir, "tests"), { recursive: true });
  fs.copyFileSync(path.join(demo, "playwright.config.ts"), path.join(dir, "playwright.config.ts"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop-test", devDependencies: { "@playwright/test": "^1.49.0" } }));
  fs.writeFileSync(path.join(os.tmpdir(), "antei-ui-secret.txt"), "outside");
  return dir;
}

function get(port, p, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: opts.method || "GET", headers: { host: opts.host || `127.0.0.1:${port}` } }, (res) => {
      let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => {
        let json = null; try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode, body, json, type: res.headers["content-type"] });
      });
    });
    req.on("error", reject); req.end();
  });
}

async function withUi(dir, fn) {
  const server = await startUi({ cwd: dir, port: 0, open: false, version: "test", quiet: true });
  try { await fn(server.address().port); } finally { server.close(); }
}

test("serves the workspace page", async () => {
  await withUi(project(), async (port) => {
    const r = await get(port, "/");
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/html/);
    assert.match(r.body, /antei workspace/);
  });
});

test("detects the Playwright project", async () => {
  await withUi(project(), async (port) => {
    const { json } = await get(port, "/api/project");
    assert.equal(json.name, "shop-test");
    assert.equal(json.supported, true);
    assert.deepEqual(json.configs, ["playwright.config.ts"]);
    assert.ok(json.specs.includes("tests/orders.spec.ts"));
    assert.equal(json.importsAntei, true);
    assert.equal(json.antei, "test");
  });
});

test("a folder without specs is reported as unsupported, with a reason", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "antei-ui-empty-"));
  await withUi(empty, async (port) => {
    const { json } = await get(port, "/api/project");
    assert.equal(json.supported, false);
    assert.match(json.reason, /No Playwright spec files/);
  });
});

test("audit returns findings with file, line and rule title", async () => {
  await withUi(project(), async (port) => {
    const { json } = await get(port, "/api/audit");
    assert.ok(json.findings > 0);
    const orders = json.files.find((f) => f.file === "tests/orders.spec.ts");
    assert.ok(orders);
    const sleep = orders.findings.find((f) => f.rule === "hard-sleep");
    assert.equal(sleep.line, 5);
    assert.equal(sleep.title, "Hard-coded sleep");
    assert.ok(json.config.some((f) => f.rule === "retries-mask"));
  });
});

test("source returns the file with suggestions; outside files are refused", async () => {
  const dir = project();
  await withUi(dir, async (port) => {
    const ok = await get(port, "/api/source?file=tests/orders.spec.ts");
    assert.equal(ok.status, 200);
    assert.match(ok.json.code, /shows the orders/);
    assert.ok(ok.json.suggestions.length > 0);
    for (const bad of ["../antei-ui-secret.txt", "/etc/passwd", "tests", "", "tests/nope.spec.ts"]) {
      const r = await get(port, "/api/source?file=" + encodeURIComponent(bad));
      assert.equal(r.status, 404, bad);
    }
  });
  assert.equal(safePath(dir, "../antei-ui-secret.txt"), null);
});

test("answers only localhost and only GET", async () => {
  await withUi(project(), async (port) => {
    assert.equal((await get(port, "/api/project", { host: "evil.example" })).status, 403);
    assert.equal((await get(port, "/api/project", { host: "localhost:" + port })).status, 200);
    assert.equal((await get(port, "/api/project", { method: "POST" })).status, 405);
    assert.equal((await get(port, "/api/nope")).status, 404);
  });
});

test("runs: empty state, then a before/after verdict from saved runs", async () => {
  const dir = project();
  await withUi(dir, async (port) => {
    const empty = await get(port, "/api/runs");
    assert.deepEqual(empty.json.runs, []);
    assert.equal(empty.json.comparison, null);
  });
  const run = (label, passed, runs) => ({
    label, when: label === "before" ? "2027-01-01T10:00:00Z" : "2027-01-01T10:05:00Z", command: "test", repeat: runs, workers: 1, durationMs: 1000,
    tests: [{ id: "tests/orders.spec.ts::shows the orders", file: "tests/orders.spec.ts", title: "shows the orders", runs, passed, failed: runs - passed,
      errors: runs - passed ? [{ message: "expect(received).toBe(expected) Received: \"Loading...\"", bucket: "api_race", evidence: "" }] : [] }],
  });
  fs.mkdirSync(path.join(dir, ".antei"));
  fs.writeFileSync(path.join(dir, ".antei", "before.json"), JSON.stringify(run("before", 5, 12)));
  fs.writeFileSync(path.join(dir, ".antei", "after.json"), JSON.stringify(run("after", 12, 12)));
  fs.writeFileSync(path.join(dir, ".antei", "junk.json"), "{not json");
  await withUi(dir, async (port) => {
    const { json } = await get(port, "/api/runs");
    assert.equal(json.runs.length, 2);
    assert.equal(json.runs[0].label, "after");
    assert.equal(json.comparison.comparison.verdict, "SUPPORTED");
    assert.ok(json.details.before.totals.runs === 12);
  });
});

test("history: empty state without a history file", async () => {
  await withUi(project(), async (port) => {
    const { json } = await get(port, "/api/history");
    assert.equal(json.entries, 0);
    assert.deepEqual(json.tests, []);
  });
});

test("the workspace page is in the published package", () => {
  const pkg = require("../package.json");
  assert.ok(pkg.files.includes("ui"));
  assert.ok(fs.existsSync(path.join(__dirname, "..", "ui", "index.html")));
});
