/**
 * `antei ui`: a local workspace in the browser for one Playwright project.
 *
 * Read-only views over what antei already computes: project detection, the static audit,
 * source with suggested fixes, saved verify runs with their verdict, and recorded history.
 * The server listens on 127.0.0.1 only, rejects requests whose Host header isn't local
 * (DNS-rebinding), and never serves a file outside the project folder.
 */
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { execFileSync, spawn } from "child_process";
import { findConfig, findConfigsWithin, findSpecs } from "../files";
import { RULES, scanFiles, riskScore, type Finding } from "../scan";
import { fixSource, suggestionFor, unifiedDiff } from "../fix";
import { loadHistory, analyzeHistory } from "../history";
import { totals, conditionsOf, type VerifyRun } from "../verify";
import { verifyJson } from "../summary";

export type UiOptions = { cwd: string; port?: number; open?: boolean; version?: string; quiet?: boolean };

const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");

function git(root: string, args: string[]): string | null {
  try { return execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).toString().trim() || null; } catch { return null; }
}

function readJson(file: string): any { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }

export function projectInfo(root: string, version?: string) {
  const pkg = readJson(path.join(root, "package.json")) || {};
  const config = findConfig(root);
  const configs = [...new Set([...(config ? [config] : []), ...findConfigsWithin(root)].map((p) => path.resolve(p)))];
  const specs = findSpecs(root);
  const pw = readJson(path.join(root, "node_modules", "@playwright", "test", "package.json"));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const importsAntei = specs.some((s) => { try { return /@nancys6549\/antei\/test/.test(fs.readFileSync(s, "utf8")); } catch { return false; } });
  return {
    root,
    name: pkg.name || path.basename(root),
    antei: version || null,
    playwright: { installed: pw?.version || null, declared: deps["@playwright/test"] || null },
    configs: configs.map((c) => rel(root, c)),
    specs: specs.map((s) => rel(root, s)),
    git: { commit: git(root, ["rev-parse", "--short", "HEAD"]), branch: git(root, ["rev-parse", "--abbrev-ref", "HEAD"]), dirty: !!git(root, ["status", "--porcelain"]) },
    importsAntei,
    supported: specs.length > 0,
    reason: specs.length ? null : "No Playwright spec files found here. Run `antei ui` from the folder that contains your playwright.config and tests.",
  };
}

function findingJson(root: string, f: Finding) {
  return { rule: f.rule, title: RULES[f.rule].title, why: RULES[f.rule].why, severity: f.severity, file: rel(root, f.file), line: f.line, column: f.column, message: f.message, snippet: f.snippet, fixable: f.fixable, intentional: !!f.intentional };
}

export function auditJson(root: string) {
  const info = projectInfo(root);
  const specs = info.specs.map((s) => path.join(root, s));
  const res = scanFiles(specs, info.configs.map((c) => path.join(root, c)));
  const files = res.files.map((r) => ({ file: rel(root, r.file), score: r.score, findings: r.findings.map((f) => findingJson(root, f)) })).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const config = res.config.map((f) => findingJson(root, f));
  const all = [...files.flatMap((f) => f.findings), ...config].filter((f) => !f.intentional);
  const count = (s: string) => all.filter((f) => f.severity === s).length;
  const byRule: Record<string, number> = {};
  for (const f of all) byRule[f.rule] = (byRule[f.rule] || 0) + 1;
  return { ms: res.ms, specs: specs.length, findings: all.length, high: count("high"), medium: count("medium"), low: count("low"), byRule, files, config };
}

/** a path inside root, or null (no traversal, no symlink escapes) */
export function safePath(root: string, p: string): string | null {
  if (!p || p.includes("\0")) return null;
  const full = path.resolve(root, p);
  let real: string;
  try { real = fs.realpathSync(full); } catch { return null; }
  const realRoot = fs.realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  return fs.statSync(real).isFile() ? real : null;
}

export function sourceJson(root: string, file: string) {
  const full = safePath(root, file);
  if (!full) return null;
  const code = fs.readFileSync(full, "utf8");
  if (code.length > 2_000_000) return { file, tooLarge: true };
  const fx = fixSource(code, full);
  return {
    file: rel(root, full),
    code,
    fixable: fx.fixed !== code,
    diff: fx.fixed !== code ? unifiedDiff(code, fx.fixed, rel(root, full)) : null,
    suggestions: fx.suggestions.map((s) => ({ line: s.finding.line, rule: s.finding.rule, title: RULES[s.finding.rule].title, suggestion: s.suggestion })),
    findings: fx.applied.map((f) => ({ line: f.line, rule: f.rule })),
  };
}

export function runsJson(root: string) {
  const dir = path.join(root, ".antei");
  const runs: { label: string; when: string; passed: number; failed: number; runs: number; tests: number; durationSeconds: number; conditions: ReturnType<typeof conditionsOf> }[] = [];
  const byLabel: Record<string, VerifyRun> = {};
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json") || f === "proof.json") continue;
      const r = readJson(path.join(dir, f)) as VerifyRun | null;
      if (!r || !Array.isArray(r.tests) || typeof r.label !== "string") continue;
      const t = totals(r);
      byLabel[r.label] = r;
      runs.push({ label: r.label, when: r.when, passed: t.passed, failed: t.failed, runs: t.runs, tests: r.tests.length, durationSeconds: Math.round(r.durationMs / 100) / 10, conditions: conditionsOf(r) });
    }
  }
  runs.sort((a, b) => (a.when < b.when ? 1 : -1));
  const before = byLabel["before"], after = byLabel["after"];
  const comparison = before && after ? verifyJson(after, before) : null;
  const details = Object.fromEntries(Object.entries(byLabel).map(([k, r]) => [k, verifyJson(r)]));
  return { runs, comparison, details };
}

export function historyJson(root: string) {
  const { entries, skipped, newer } = loadHistory(root);
  return { entries: entries.length, skipped, newer, tests: analyzeHistory(entries) };
}

function send(res: http.ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  res.end(data);
}

export function uiHandler(root: string, version?: string) {
  const page = path.resolve(__dirname, "..", "..", "ui", "index.html");
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return send(res, 403, { error: "antei ui only answers requests to localhost" });
    if (req.method !== "GET") return send(res, 405, { error: "read-only" });
    const url = new URL(req.url || "/", "http://localhost");
    try {
      switch (url.pathname) {
        case "/": case "/index.html":
          return fs.existsSync(page) ? send(res, 200, fs.readFileSync(page, "utf8"), "text/html; charset=utf-8") : send(res, 500, "antei ui page missing; reinstall antei", "text/plain");
        case "/api/project": return send(res, 200, projectInfo(root, version));
        case "/api/audit": return send(res, 200, auditJson(root));
        case "/api/source": {
          const s = sourceJson(root, url.searchParams.get("file") || "");
          return s ? send(res, 200, s) : send(res, 404, { error: "not a file in this project" });
        }
        case "/api/runs": return send(res, 200, runsJson(root));
        case "/api/history": return send(res, 200, historyJson(root));
        default: return send(res, 404, { error: "not found" });
      }
    } catch (e: any) {
      return send(res, 500, { error: String(e?.message || e) });
    }
  };
}

function openBrowser(url: string) {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); } catch { /* the URL is printed anyway */ }
}

export function startUi(o: UiOptions): Promise<http.Server> {
  const root = path.resolve(o.cwd);
  const server = http.createServer(uiHandler(root, o.version));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 4747, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : o.port;
      const url = `http://127.0.0.1:${port}/`;
      if (!o.quiet) {
        console.log(`antei workspace for ${root}`);
        console.log(`  ${url}   (local only, read-only; Ctrl+C to stop)`);
      }
      if (o.open) openBrowser(url);
      resolve(server);
    });
  });
}
