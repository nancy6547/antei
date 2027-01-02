/**
 * Static scan: finds flake-prone patterns in Playwright specs without launching
 * a browser. Pure TypeScript AST, so it is fast and has no false hits from
 * comments or strings.
 */
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

export type Rule = "hard-sleep" | "brittle-locator" | "missing-await" | "networkidle" | "retries-mask" | "force-click" | "non-retrying-assert";

export type Finding = {
  rule: Rule;
  file: string;
  line: number;
  column: number;
  message: string;
  snippet: string;
  /** a safe automatic fix exists (applied only by `antei fix --apply`) */
  fixable: boolean;
  severity: "high" | "medium" | "low";
  /** for hard-sleep: a sleep that guards a "should NOT happen" check is left alone */
  intentional?: boolean;
  start: number;
  end: number;
};

export const RULES: Record<Rule, { severity: Finding["severity"]; title: string; why: string }> = {
  "hard-sleep": {
    severity: "high",
    title: "Hard-coded sleep",
    why: "waitForTimeout waits a fixed time: too short on a slow CI runner (flaky), too long everywhere else (slow). Wait for the thing you need instead.",
  },
  "non-retrying-assert": {
    severity: "high",
    title: "Assertion reads the page once",
    why: "expect(await locator.count()) or expect(await locator.isVisible()) checks a value at one instant and never retries, so it fails whenever the page is a moment slow. Web-first assertions like await expect(locator).toHaveCount(0) keep checking until the timeout.",
  },
  "missing-await": {
    severity: "high",
    title: "Action not awaited",
    why: "A Playwright action without await runs in the background; the next line can run before it finishes, and its error is lost.",
  },
  "brittle-locator": {
    severity: "medium",
    title: "Brittle locator",
    why: "nth-child, XPath, long CSS chains and generated class names break when the layout or build changes. Prefer getByRole / getByLabel / getByTestId.",
  },
  networkidle: {
    severity: "medium",
    title: "networkidle wait",
    why: "Playwright discourages 'networkidle': analytics, polling and websockets keep the network busy, so it is slow or never settles.",
  },
  "force-click": {
    severity: "low",
    title: "force: true",
    why: "force skips Playwright's actionability checks, so the test can click a covered or disabled element a real user couldn't.",
  },
  "retries-mask": {
    severity: "medium",
    title: "Retries hide flakes",
    why: "retries > 0 makes a test that fails 1 in 3 runs look green. Keep retries for CI stability if you must, but measure with retries: 0.",
  },
};

/** reading these once and asserting on the value doesn't retry; each has a web-first equivalent */
const ONE_SHOT: Record<string, string> = {
  count: "toHaveCount(n)", textContent: "toHaveText(...) / toContainText(...)", innerText: "toHaveText(...)", allTextContents: "toHaveText([...])",
  isVisible: "toBeVisible() / toBeHidden()", isHidden: "toBeHidden()", isChecked: "toBeChecked()", isEnabled: "toBeEnabled()",
  isDisabled: "toBeDisabled()", isEditable: "toBeEditable()", getAttribute: "toHaveAttribute(name, value)", inputValue: "toHaveValue(...)",
  url: "toHaveURL(...)", title: "toHaveTitle(...)", innerHTML: "toContainText(...)",
};
const ACTIONS = new Set([
  "click", "dblclick", "fill", "type", "press", "check", "uncheck", "selectOption", "hover", "tap", "focus",
  "goto", "reload", "goBack", "goForward", "setInputFiles", "dragTo", "waitForSelector", "waitForURL",
  "waitForLoadState", "waitForResponse", "waitForRequest", "screenshot", "pressSequentially", "clear", "waitFor",
  "scrollIntoViewIfNeeded", "blur", "dispatchEvent", "selectText", "close",
]);
/** web-first assertions are async: without await they never wait and their failure is lost */
const ASYNC_MATCHERS = new Set([
  "toBeVisible", "toBeHidden", "toBeEnabled", "toBeDisabled", "toBeChecked", "toBeEditable", "toBeEmpty", "toBeFocused",
  "toBeAttached", "toBeInViewport", "toHaveText", "toContainText", "toHaveValue", "toHaveValues", "toHaveAttribute",
  "toHaveClass", "toHaveCount", "toHaveCSS", "toHaveId", "toHaveURL", "toHaveTitle", "toHaveScreenshot", "toPass",
  "toHaveAccessibleName", "toHaveAccessibleDescription", "toHaveRole", "toHaveJSProperty",
]);
const LOCATOR_FNS = new Set(["locator", "$", "$$", "$eval", "$$eval", "waitForSelector", "click", "fill", "hover", "check"]);
const NEGATIVE = [".toBeHidden(", ".not.", ".toBeLessThan", ".toHaveCount(0)", ".toHaveLength(0)", ".toBeFalsy(", ".toBeNull(", ".toBeDisabled("];

function lineCol(sf: ts.SourceFile, pos: number) {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function statementOf(node: ts.Node): ts.Statement | undefined {
  let n: ts.Node | undefined = node;
  while (n && !ts.isExpressionStatement(n) && !ts.isVariableStatement(n) && !ts.isReturnStatement(n)) n = n.parent;
  return n as ts.Statement | undefined;
}

function codeAfter(stmt: ts.Statement, sf: ts.SourceFile, count = 3): string {
  const parent = stmt.parent;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) return "";
  const i = parent.statements.indexOf(stmt);
  return parent.statements.slice(i + 1, i + 1 + count).map((s) => s.getText(sf)).join("\n");
}

/** Words in a nearby comment that mean the sleep is deliberate. A lint disable or "to prevent timeouts" does not count: on the benchmark those sleeps were real flaky-test patches. */
const EXPLAINED_SLEEP = /\bNOSONAR\b|\bintentional(ly)?\b|\bdeliberate(ly)?\b|\bon purpose\b|\babsence\b|\bmust ?n[o']t\b|\bshould ?n[o']t\b|\bout-?wait/i;

/** Comment text on the lines just above a statement and at the end of its own line. */
function commentsAround(stmt: ts.Statement, sf: ts.SourceFile): string {
  const text = sf.text;
  const parts: string[] = [];
  for (const r of ts.getLeadingCommentRanges(text, stmt.getFullStart()) || []) parts.push(text.slice(r.pos, r.end));
  const lineEnd = text.indexOf("\n", stmt.end);
  for (const r of ts.getTrailingCommentRanges(text, stmt.end) || []) if (lineEnd < 0 || r.pos < lineEnd) parts.push(text.slice(r.pos, r.end));
  return parts.join("\n");
}

/** True when the next statement asserts a value equals something captured before the sleep. */
function stabilityCheck(stmt: ts.Statement, sf: ts.SourceFile, after: string): boolean {
  const m = after.match(/\bexpect(?:\.soft)?\([\s\S]*\)\s*\.(?:toBe|toEqual|toStrictEqual)\(\s*([A-Za-z_$][\w$]*)\s*\)/);
  if (!m) return false;
  const parent = stmt.parent;
  if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) return false;
  const i = parent.statements.indexOf(stmt);
  const before = parent.statements.slice(Math.max(0, i - 4), i).map((x) => x.getText(sf)).join("\n");
  return new RegExp("\\b(?:const|let|var)\\s+" + m[1] + "\\b").test(before);
}

/** Why a selector string is brittle, or null if it looks fine. */
export function brittleReason(sel: string): string | null {
  const s = sel.trim();
  if (/^(xpath=|\/\/|\(\/\/)/.test(s)) return "XPath selector";
  if (/:nth-(child|of-type)\(/.test(s)) return "nth-child position";
  if (/>>\s*nth=\d/.test(s)) return "nth= position";
  // build-generated hashes (css-1x9f2a, sc-bdVaJa, jsx-3492, Button_root__x7Yq2) change on every build.
  // Hand-written naming like .mx_RoomView_body or .btn_primary is stable, so it isn't flagged.
  const lib = [...s.matchAll(/\.(css|sc|jsx|emotion|styled)-([a-zA-Z0-9]{4,})(?![\w-])/g)]
    .some((m) => /\d/.test(m[2]) || (m[1] === "sc" && /[a-z]/.test(m[2]) && /[A-Z]/.test(m[2])));
  const cssModule = [...s.matchAll(/\.[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+__([a-zA-Z0-9_-]{5})(?![\w-])/g)].some((m) => /\d/.test(m[1]));
  if (lib || cssModule) return "generated class name";
  if (/^(role|text|data-testid|internal:|id=|label=|placeholder=)/.test(s)) return null;
  // ignore quoted text and (...) arguments like :has-text("Connect Apple"), then judge each comma-separated selector
  const bare = s.replace(/"[^"]*"|'[^']*'/g, '""').replace(/\([^()]*\)/g, "()");
  if (!/[.#\[>:]|^[a-z]+(\s|$)/i.test(bare)) return null; // plain words, not CSS
  const levels = Math.max(...bare.split(",").map((part) => part.trim().split(/\s*>\s*|\s+/).filter(Boolean).length));
  if (levels >= 4) return `long CSS chain (${levels} levels)`;
  return null;
}

function isAwaitedOrReturned(node: ts.Node): boolean {
  let n: ts.Node = node;
  // walk up through chained calls/props/parens to the outermost expression
  while (n.parent && (ts.isPropertyAccessExpression(n.parent) || ts.isCallExpression(n.parent) || ts.isParenthesizedExpression(n.parent))) {
    if (ts.isCallExpression(n.parent) && n.parent.expression !== n) break; // we are an argument
    n = n.parent;
  }
  let p = n.parent;
  // a ? b : c, (x as T), x!: keep walking to where the value goes
  while (p && (ts.isConditionalExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isParenthesizedExpression(p))) p = p.parent;
  if (!p) return false;
  if (ts.isAwaitExpression(p) || ts.isReturnStatement(p) || ts.isArrowFunction(p)) return true;
  if (ts.isVariableDeclaration(p) || ts.isBinaryExpression(p) || ts.isArrayLiteralExpression(p) || ts.isCallExpression(p)) return true; // stored/passed: Promise.all etc.
  if (ts.isPropertyAccessExpression(p)) return true; // .then(...)
  return false;
}

function insideAsync(node: ts.Node): boolean {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if (ts.isFunctionLike(n)) return !!(ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Async);
    n = n.parent;
  }
  return false;
}

/** Inside a callback that Playwright re-runs until it passes: expect.poll(fn), expect(fn).toPass(), waitForFunction(fn). */
function insideRetryCallback(node: ts.Node): boolean {
  let n: ts.Node | undefined = node.parent;
  while (n) {
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.parent && ts.isCallExpression(n.parent)) {
      const call = n.parent;
      const callee = call.expression.getText();
      if (/(^|\.)(poll|waitForFunction|toPass)$/.test(callee) || /^expect(\.soft)?$/.test(callee)) return true;
      // expect(fn).toPass(): the callback is expect's argument and .toPass() wraps it
      if (call.parent && ts.isPropertyAccessExpression(call.parent) && call.parent.name.text === "toPass") return true;
    }
    n = n.parent;
  }
  return false;
}

function looksLikePlaywrightReceiver(text: string): boolean {
  return /\b(page|frame|locator|el|element|button|input|link|row|dialog|popup|newPage|context)\w*\b/i.test(text) ||
    /\.(locator|getBy\w+|first|last|nth|filter)\(/.test(text);
}

/** Rules that failed evaluation stay off unless asked for (ANTEI_EXPERIMENTAL=1 or --experimental). */
export const experimentalEnabled = () => process.env.ANTEI_EXPERIMENTAL === "1";

/**
 * Page-object helpers that wait for the page to settle, by method name.
 * A helper settles if its body awaits a Playwright wait (waitForResponse, locator.waitFor, a web-first
 * expect, toPass...) or calls another helper that does. A name counts only if every definition of it
 * settles, so an unrelated method with the same name keeps the finding.
 */
export interface HelperIndex {
  /** method name -> settles, true only if every definition of that name settles */
  byName: Map<string, boolean>;
  /** "Class.method" -> settles */
  byClass: Map<string, boolean>;
  /** property or variable name -> class, from `x: Class`, `x = new Class(...)`, `this.x = new Class(...)` */
  propType: Map<string, string>;
  /** lower-cased class name -> class name */
  classes: Map<string, string>;
}

const WAIT_CALL = /\b(waitForResponse|waitForRequest|waitForLoadState|waitForURL|waitForSelector|waitForFunction|waitForEvent)\s*\(|\.waitFor\s*\(/;

export function buildHelperIndex(files: string[]): HelperIndex {
  type Def = { cls: string | null; direct: boolean; thisCalls: string[]; bareCalls: string[] };
  const defs = new Map<string, Def[]>();
  const propType = new Map<string, string>();
  const classes = new Map<string, string>();
  const matcher = new RegExp(`\\.(${[...ASYNC_MATCHERS].join("|")})\\s*\\(`);
  for (const file of files) {
    let code: string;
    try { const st = fs.statSync(file); if (st.size > 400_000) continue; code = fs.readFileSync(file, "utf8"); } catch { continue; }
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const record = (name: string, body: ts.Node | undefined, cls: string | null) => {
      if (!body) return;
      const text = body.getText(sf).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      const thisCalls = [...text.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
      const bareCalls = [...text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);
      const list = defs.get(name) || [];
      list.push({ cls, direct: WAIT_CALL.test(text) || matcher.test(text), thisCalls, bareCalls });
      defs.set(name, list);
    };
    const typeName = (t: ts.TypeNode | undefined) => t && ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) ? t.typeName.text : null;
    const newName = (e: ts.Expression | undefined) => e && ts.isNewExpression(e) && ts.isIdentifier(e.expression) ? e.expression.text : null;
    const visit = (n: ts.Node, cls: string | null) => {
      if (ts.isClassDeclaration(n) && n.name) { cls = n.name.text; classes.set(cls.toLowerCase(), cls); }
      if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name && ts.isIdentifier(n.name)) record(n.name.text, n.body, ts.isMethodDeclaration(n) ? cls : null);
      else if ((ts.isPropertyDeclaration(n) || ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && n.name && ts.isIdentifier(n.name)
        && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) record(n.name.text, n.initializer.body, ts.isPropertyDeclaration(n) ? cls : null);
      if ((ts.isPropertyDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n)) && n.name && ts.isIdentifier(n.name)) {
        const t = typeName(n.type) || newName(n.initializer);
        if (t) propType.set(n.name.text, t);
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)) {
        const t = newName(n.right);
        if (t) propType.set(n.left.name.text, t);
      }
      ts.forEachChild(n, (c) => visit(c, cls));
    };
    visit(sf, null);
  }
  const byClass = new Map<string, boolean>();
  const byName = new Map<string, boolean>();
  const settled = (d: Def) => d.direct
    || d.thisCalls.some((c) => (d.cls && byClass.get(`${d.cls}.${c}`)) || (!d.cls && byName.get(c)))
    || d.bareCalls.some((c) => byName.get(c));
  for (let round = 0, changed = true; changed && round < 10; round++) {
    changed = false;
    for (const [name, list] of defs) {
      for (const d of list) if (d.cls && !byClass.get(`${d.cls}.${name}`) && settled(d)) { byClass.set(`${d.cls}.${name}`, true); changed = true; }
      const all = list.every((d) => settled(d));
      if (all && !byName.get(name)) { byName.set(name, true); changed = true; }
    }
  }
  for (const [name, list] of defs) {
    if (!byName.has(name)) byName.set(name, false);
    for (const d of list) if (d.cls && !byClass.has(`${d.cls}.${name}`)) byClass.set(`${d.cls}.${name}`, false);
  }
  return { byName, byClass, propType, classes };
}

/** The helper index for the folders the specs live in: every non-spec .ts/.js file there, capped. */
export function helperIndexFor(roots: string[], max = 3000): HelperIndex {
  const SKIP = new Set(["node_modules", "dist", "build", "coverage", "playwright-report", "test-results"]);
  const files: string[] = [];
  const seen = new Set<string>();
  const walk = (d: string) => {
    if (files.length >= max || seen.has(d)) return;
    seen.add(d);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= max) return;
      if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push(full);
    }
  };
  for (const r of roots) walk(r);
  return buildHelperIndex(files);
}

/** The statement right before the one holding `node` called a helper that waits for the page. */
function afterSettlingHelper(node: ts.Node, helpers: HelperIndex | undefined, local?: Map<string, string>): boolean {
  if (!helpers || helpers.byName.size === 0) return false;
  let stmt: ts.Node = node;
  while (stmt.parent && !ts.isBlock(stmt.parent) && !ts.isSourceFile(stmt.parent)) stmt = stmt.parent;
  const parent = stmt.parent as ts.Block | ts.SourceFile | undefined;
  if (!parent) return false;
  const i = parent.statements.indexOf(stmt as ts.Statement);
  const prev = i > 0 ? parent.statements[i - 1] : undefined;
  if (!prev || !ts.isExpressionStatement(prev) || !ts.isAwaitExpression(prev.expression) || !ts.isCallExpression(prev.expression.expression)) return false;
  const callee = prev.expression.expression.expression;
  if (ts.isIdentifier(callee)) return helpers.byName.get(callee.text) === true;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const name = callee.name.text;
  // find the receiver's class: n8n.dataTableDetails.search() -> DataTableDetails.search
  const recv = callee.expression;
  const recvName = ts.isPropertyAccessExpression(recv) ? recv.name.text : ts.isIdentifier(recv) ? recv.text : "";
  const cls = (local && local.get(recvName)) || helpers.propType.get(recvName) || helpers.classes.get(recvName.toLowerCase());
  if (cls && helpers.byClass.has(`${cls}.${name}`)) return helpers.byClass.get(`${cls}.${name}`) === true;
  return helpers.byName.get(name) === true;
}

export function scanSource(code: string, file = "spec.ts", helperSource?: HelperIndex | (() => HelperIndex)): Finding[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  // built only when a read-once candidate needs it, so most scans never index page objects
  let helpers: HelperIndex | undefined;
  let local: Map<string, string> | undefined;
  const settledBefore = (n: ts.Node): boolean => {
    if (!helperSource) return false;
    if (!helpers) {
      helpers = typeof helperSource === "function" ? helperSource() : helperSource;
      local = new Map();
      const v = (x: ts.Node) => {
        if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.initializer && ts.isNewExpression(x.initializer) && ts.isIdentifier(x.initializer.expression)) local!.set(x.name.text, x.initializer.expression.text);
        ts.forEachChild(x, v);
      };
      v(sf);
    }
    return afterSettlingHelper(n, helpers, local);
  };
  const out: Finding[] = [];
  const add = (rule: Rule, node: ts.Node, message: string, extra: Partial<Finding> = {}) => {
    const start = node.getStart(sf);
    out.push({
      rule, file, ...lineCol(sf, start), message, snippet: node.getText(sf).split("\n")[0].slice(0, 120),
      fixable: false, severity: RULES[rule].severity, start, end: node.getEnd(), ...extra,
    });
  };

  // const n = await items.count(); expect(n).toBe(3): read once into a variable, then asserted
  const storedReadOnce = (stmt: ts.VariableStatement) => {
    for (const d of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer || !ts.isAwaitExpression(d.initializer)) continue;
      const call = d.initializer.expression;
      if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) continue;
      const read = call.expression.name.text;
      const on = call.expression.expression.getText(sf);
      const noArg = new Set(["count", "textContent", "innerText", "allTextContents", "innerHTML", "inputValue", "url", "title"]);
      const isPage = /(^|\.)(page|frame|\w*Page|\w*Frame)$/i.test(on);
      const ok = read === "evaluate" ? isPage && !/\bfetch\s*\(|\brequest\b/.test(call.arguments.map((a) => a.getText(sf)).join(" "))
        : ONE_SHOT[read] && (!noArg.has(read) || call.arguments.length === 0) &&
          (read === "url" || read === "title" ? isPage : !/\b(prisma|db|database|knex|sql|repo|repository|model|client|api|request|response|res|data|json|body|JSON|Object|Math|Array)\b/i.test(on.split(".")[0]));
      if (!ok) continue;
      // read inside expect(...).toPass() / expect.poll(): the whole block re-runs, so the read is fresh each attempt
      if (insideRetryCallback(stmt)) continue;
      // right after a page-object call that already waits for the page (n8n's dataTableDetails.search())
      if (settledBefore(stmt)) continue;
      const name = d.name.text;
      const parent = stmt.parent;
      if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) continue;
      const i = parent.statements.indexOf(stmt);
      const used = new RegExp(`\\b${name}\\b`);
      // the first statement that uses the value asserts on it, even inside a callback or a toPass() block
      const asserted = new RegExp(`\\bexpect(\\.soft)?\\(\\s*${name}\\s*[),.]`);
      for (const next of parent.statements.slice(i + 1, i + 4)) {
        const t = next.getText(sf);
        if (!used.test(t)) continue;
        if (asserted.test(t) && !/\.not\./.test(t)) {
          const hint = read === "evaluate" ? "await page.waitForFunction(...) or await expect.poll(() => page.evaluate(...))"
            : read === "url" || read === "title" ? `await expect(page).${ONE_SHOT[read]}` : `await expect(locator).${ONE_SHOT[read]} or await expect.poll(...)`;
          add("non-retrying-assert", stmt, `${name} = await ${on.split("\n")[0].slice(0, 40)}.${read}() is read once, then asserted; use ${hint}`);
        }
        break; // only the first use counts
      }
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isVariableStatement(node)) storedReadOnce(node);
    // a hand-rolled sleep: new Promise((r) => setTimeout(r, 2000)) is waitForTimeout under another name
    // EXPERIMENTAL (off by default): on today's code in 11 projects, only about 2 of 15 sampled hand-rolled
    // sleeps were real "wait for the page" sleeps; most were polling loops, timestamp gaps or mocked delays.
    if (experimentalEnabled() && ts.isNewExpression(node) && node.expression.getText(sf) === "Promise" && node.arguments?.length === 1) {
      const fn = node.arguments[0];
      if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters.length >= 1) {
        const resolve = fn.parameters[0].name.getText(sf);
        const body = fn.body.getText(sf);
        const m = body.match(new RegExp(`^\\{?\\s*(?:return\\s+)?setTimeout\\s*\\(\\s*${resolve}\\s*,\\s*([^)]+)\\)\\s*;?\\s*\\}?$`));
        if (m) {
          const stmt = statementOf(node);
          const after = stmt ? codeAfter(stmt, sf, 1) : "";
          // a delay computed from the clock (msLeftInBucket + 100) waits for time itself, like a rate-limit window
          const computed = !/^[\d_]+$/.test(m[1].trim());
          // inside a page.route() handler, a sleep delays a mocked response on purpose (simulated slow network)
          let inRoute = /\broute\.(continue|fulfill|abort|fallback)\s*\(/.test(after);
          for (let p: ts.Node | undefined = node.parent; p && !inRoute; p = p.parent) {
            if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent && ts.isCallExpression(p.parent) &&
                ts.isPropertyAccessExpression(p.parent.expression) && /^(route|routeFromHAR|routeWebSocket)$/.test(p.parent.expression.name.text)) inRoute = true;
          }
          const intentional = computed || inRoute || (/\bexpect\b/.test(after) && NEGATIVE.some((p) => after.includes(p)));
          add("hard-sleep", node, intentional
            ? inRoute ? `a ${m[1].trim()} ms delay inside a route handler simulates a slow response on purpose; left alone` : computed ? `a computed sleep (${m[1].trim().slice(0, 40)}) waits for time itself, like a rate-limit window; left alone` : `a hand-rolled ${m[1].trim()} ms sleep guards a "should NOT happen" check; left alone`
            : `new Promise(setTimeout ${m[1].trim()} ms) is a hard sleep: wait for the element, URL or response you need instead`, { intentional, severity: intentional ? "low" : "high" });
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const receiver = node.expression.expression.getText(sf);
      const arg0 = node.arguments[0];

      if (method === "waitForTimeout") {
        const stmt = statementOf(node);
        // intentional only when the VERY NEXT statement is a "should NOT happen" assertion,
        // e.g. waitForTimeout(500); expect(spy).not.toHaveBeenCalled(). An action in between means
        // the sleep is just waiting for the page.
        const after = stmt ? codeAfter(stmt, sf, 1) : "";
        const negative = /\bexpect\b/.test(after) && NEGATIVE.some((p) => after.includes(p));
        // "nothing changed" checks: const still = read(); waitForTimeout(n); expect(read()).toBe(still)
        const stable = !!stmt && stabilityCheck(stmt, sf, after);
        // a comment that says why the sleep is there on purpose (not "to prevent timeouts")
        const why = stmt ? commentsAround(stmt, sf) : "";
        const explained = EXPLAINED_SLEEP.test(why);
        const intentional = negative || stable || explained;
        const ms = arg0 && ts.isNumericLiteral(arg0) ? Number(arg0.text) : null;
        const reason = negative ? `guards a "should NOT happen" check` : stable ? `checks that nothing changed over time` : `has a comment saying it's on purpose`;
        add("hard-sleep", node, intentional
          ? `waitForTimeout(${ms ?? "?"}) ${reason}; left alone`
          : `waitForTimeout(${ms ?? "?"}): wait for the element, URL or response you need instead`, { intentional, severity: intentional ? "low" : "high" });
      }

      if (method === "waitForLoadState" && arg0 && ts.isStringLiteralLike(arg0) && arg0.text === "networkidle") {
        add("networkidle", node, "waitForLoadState('networkidle'): wait for a specific response or element instead");
      }
      if ((method === "goto" || method === "reload" || method === "waitForURL") && node.arguments.some((a) => ts.isObjectLiteralExpression(a) && /waitUntil\s*:\s*['"]networkidle['"]/.test(a.getText(sf)))) {
        add("networkidle", node, `${method}(..., { waitUntil: 'networkidle' }): wait for a specific response or element instead`);
      }

      // page.fill(selector, value) takes a selector first; locator.fill(value) does not
      const selectorFirst = ["locator", "$", "$$", "$eval", "$$eval", "waitForSelector"].includes(method) ||
        /(^|\.)(page|frame|mainFrame\(\)|\w*Page|\w*Frame)$/.test(receiver);
      if (LOCATOR_FNS.has(method) && selectorFirst && arg0 && ts.isStringLiteralLike(arg0)) {
        const why = brittleReason(arg0.text);
        if (why) add("brittle-locator", arg0, `${why}: "${arg0.text.slice(0, 60)}"; prefer getByRole / getByLabel / getByTestId`);
      }

      // only an action's own options: request.delete(url, { data: { force: true } }) is an API flag, not a forced click
      const FORCEABLE = new Set(["click", "dblclick", "tap", "check", "uncheck", "setChecked", "hover", "fill", "clear", "selectOption", "dragTo", "selectText", "press", "type", "pressSequentially"]);
      if (FORCEABLE.has(method) && node.arguments.some((a) => ts.isObjectLiteralExpression(a) && a.properties.some((pr) => ts.isPropertyAssignment(pr) && pr.name.getText(sf) === "force" && pr.initializer.kind === ts.SyntaxKind.TrueKeyword))) {
        add("force-click", node, `${method}({ force: true }) skips actionability checks`);
      }

      // expect(await locator.count()).toBe(0): the value is read once, then compared
      if (ts.isIdentifier(node.expression) === false && ts.isCallExpression(node.expression.expression)) {
        const ex = node.expression.expression;
        const callee = ex.expression.getText(sf);
        const a0 = ex.arguments[0];
        if ((callee === "expect" || callee === "expect.soft") && a0 && ts.isAwaitExpression(a0) && ts.isCallExpression(a0.expression) && ts.isPropertyAccessExpression(a0.expression.expression) && !insideRetryCallback(node) && !settledBefore(node)) {
          const read = a0.expression.expression.name.text;
          const on = a0.expression.expression.expression.getText(sf);
          // Playwright's count/textContent/innerText/allTextContents take no arguments; a DB or API client's do
          const noArgReads = new Set(["count", "textContent", "innerText", "allTextContents", "innerHTML", "inputValue", "url", "title"]);
          const argsOk = !noArgReads.has(read) || a0.expression.arguments.length === 0;
          const notClient = !/\b(prisma|db|database|knex|sql|repo|repository|model|client|api|request|response|res|data|json|body|JSON|Object|Math|Array)\b/i.test(on.split(".")[0]);
          if (read === "evaluate" && /(^|\.)(page|frame|\w*Page|\w*Frame)$/i.test(on) && !/\bfetch\s*\(/.test(a0.getText(sf)) && !/\.not\./.test(node.getText(sf))) {
            add("non-retrying-assert", node, `expect(await ${on.split("\n")[0].slice(0, 40)}.evaluate(...)) checks the page once; use await page.waitForFunction(...) or await expect.poll(() => page.evaluate(...))`);
          } else if (ONE_SHOT[read] && argsOk && (read === "url" || read === "title" ? /page/i.test(on) : notClient)) {
            add("non-retrying-assert", node, `expect(await ${on.split("\n")[0].slice(0, 50)}.${read}()).${method}(...) checks once; use await expect(${read === "url" || read === "title" ? "page" : "locator"}).${ONE_SHOT[read]}`);
          }
        }
        // EXPERIMENTAL: expect(await getState(page)).toMatchObject(...): a test helper that reads the page,
        // called once and compared with a matcher that doesn't retry (tldraw's flaky "select drag" test).
        // Skipped inside expect.poll / toPass callbacks, where it is re-run on every attempt.
        if (experimentalEnabled() && (callee === "expect" || callee === "expect.soft") && a0 && ts.isAwaitExpression(a0) && ts.isCallExpression(a0.expression)
          && ts.isIdentifier(a0.expression.expression) && !ASYNC_MATCHERS.has(method) && !/\.not\./.test(node.getText(sf))
          && a0.expression.arguments.some((g) => ts.isIdentifier(g) && /^(page|frame|\w*Page)$/.test(g.text))
          && !insideRetryCallback(node)) {
          const fn = a0.expression.expression.text;
          add("non-retrying-assert", node, `expect(await ${fn}(page)).${method}(...) reads the page once through a helper; use await expect.poll(() => ${fn}(page)).${method}(...)`);
        }
      }

      if (ASYNC_MATCHERS.has(method) && /^expect(\.soft|\.poll)?\s*\(/.test(receiver.trim()) && !isAwaitedOrReturned(node) && insideAsync(node)) {
        add("missing-await", node, `expect(...).${method}() is not awaited, so it never waits and a failure can be lost`, { fixable: true });
      }

      if (ACTIONS.has(method) && looksLikePlaywrightReceiver(receiver) && !isAwaitedOrReturned(node) && insideAsync(node)) {
        // started on purpose and observed next: page.goto(x); then wait for a request/event it triggers.
        // Awaiting it would change what the test checks, so it's reported as deliberate and never auto-fixed.
        const stmt = statementOf(node);
        const next = stmt ? codeAfter(stmt, sf, 1) : "";
        const lead = stmt ? code.slice(Math.max(0, code.lastIndexOf("\n", Math.max(0, code.lastIndexOf("\n", stmt.getStart(sf) - 1) - 1))), stmt.getStart(sf)) : "";
        const deliberate = /intention|on purpose|deliberately|don't await|do not await|no await/i.test(lead) ||
          /\.on\s*\(\s*["'](request|requestfailed|response|console|dialog|popup|load|framenavigated|download)/.test(next);
        if (deliberate) add("missing-await", node, `${receiver}.${method}(...) is not awaited, apparently on purpose (the next step watches what it triggers); left alone`, { intentional: true, severity: "low", fixable: false });
        else add("missing-await", node, `${receiver}.${method}(...) is not awaited`, { fixable: true });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out.sort((a, b) => a.start - b.start);
}

/** retries > 0 in a playwright config (not behind process.env.CI ? x : 0, which is reported softer). */
export function scanConfig(code: string, file: string): Finding[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const out: Finding[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === "retries") {
      const v = node.initializer;
      const text = v.getText(sf);
      const nums = (text.match(/\d+/g) || []).map(Number);
      if (nums.some((n) => n > 0)) {
        const start = node.getStart(sf);
        out.push({
          rule: "retries-mask", file, ...lineCol(sf, start), snippet: node.getText(sf).slice(0, 120), fixable: false,
          severity: "medium", start, end: node.getEnd(),
          message: `retries: ${text}; flaky tests pass on retry and stay hidden. Measure with \`antei verify\` (retries 0)`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export type FileReport = { file: string; findings: Finding[]; score: number };

const WEIGHT = { high: 10, medium: 5, low: 1 };

/** 0 (clean) to 100 (very flake-prone). */
export function riskScore(findings: Finding[]): number {
  const raw = findings.filter((f) => !f.intentional).reduce((s, f) => s + WEIGHT[f.severity], 0);
  return Math.min(100, raw);
}

/** Where page objects for these specs live: each config's folder, else the specs' common folder. */
export function helperRoots(files: string[], configs: string[]): string[] {
  if (configs.length) return [...new Set(configs.map((c) => path.dirname(path.resolve(c))))];
  if (!files.length) return [];
  let common = path.dirname(path.resolve(files[0]));
  for (const f of files.slice(1)) { const d = path.dirname(path.resolve(f)); while (!(d + path.sep).startsWith(common + path.sep) && path.dirname(common) !== common) common = path.dirname(common); }
  return [common];
}

export function scanFiles(files: string[], configFile: string | string[] | null): { files: FileReport[]; config: Finding[]; ms: number } {
  const t0 = Date.now();
  const configs0 = configFile == null ? [] : Array.isArray(configFile) ? configFile : [configFile];
  let index: HelperIndex | undefined;
  const helpers = () => (index ||= helperIndexFor(helperRoots(files, configs0)));
  const reports = files.map((file) => {
    const findings = scanSource(fs.readFileSync(file, "utf8"), file, helpers);
    return { file, findings, score: riskScore(findings) };
  });
  const configs = configFile == null ? [] : Array.isArray(configFile) ? configFile : [configFile];
  const config = configs.flatMap((c) => scanConfig(fs.readFileSync(c, "utf8"), c));
  return { files: reports, config, ms: Date.now() - t0 };
}
