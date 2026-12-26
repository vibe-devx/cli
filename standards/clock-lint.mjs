// The timing rule of the coding standard (hub kb/process/coding-standard.md): a test never compares a literal date with the
// real clock (C11/C12 retros), and never waits a fixed number of milliseconds (C46-F2). The hub owns this file; each repo
// keeps an unchanged copy of it and of clock-lint.d.mts, and its own clock-lint.test.ts says which files it reads.
//
// It reads source text, not types, so these stay open:
// - `clockLint` reads strings and comments too, and does not know what is compared: a fixture date beside an unrelated
//   `Date.now()` is flagged. The repo's test lists such a file with its reason.
// - `clockLint` reads a test with what opens its groups: a date or a clock in a helper written after a test passes, and so
//   does one in a `before` hook of a later `describe`.
// - a sleep is seen by its form only: a helper with another name, or a wait whose milliseconds are a variable, passes.
// - under `shouldAdvanceTime` the fake clock follows the real one, and a sleep there passes as under any fake clock.

const LITERAL_DATE = /\d{4}-\d{2}-\d{2}|\b\d{13}\b/;
const REAL_CLOCK = /\bDate\.now\(\)|\bnew Date\(\s*\)/;
const CLOCK_CONTROL = new RegExp(
  [
    String.raw`\bvi\.(?:setSystemTime|useFakeTimers)\b`,
    String.raw`\bvi\.spyOn\(Date,\s*["']now["']\)`,
    String.raw`\bnow\s*:(?!\s*(?:Date\.now\(\)|new Date\(\s*\)))`, // `now` read from the real clock is no injection
    String.raw`[(,]\s*now\s*[,)=]`,
    String.raw`\bnow\s*=>`,
  ].join("|"),
);

/** Why a test file's source breaks the date rule, or null. */
export function clockLint(source) {
  if (!LITERAL_DATE.test(source) || !REAL_CLOCK.test(source)) return null; // most files: the rest finds every test
  const scopes = readScopes(codeOnly(source));
  const tests = scopes.filter((s) => s.kind === "test");
  const breaks = (tests.length ? tests.map((test) => textFor(source, scopes, test, tests[0])) : [{ read: source, setUp: "" }]).some(
    ({ read, setUp }) => LITERAL_DATE.test(read) && REAL_CLOCK.test(read) && !CLOCK_CONTROL.test(`${read}\n${setUp}`),
  );
  if (!breaks) return null;
  return "has a literal date and reads the real clock: fake it (vi.useFakeTimers / vi.setSystemTime) or inject `now`";
}

/**
 * What one test is read with: its own text and how each group around it starts, up to its first test or inner group. The
 * groups' `before` hooks only say which clock runs (`setUp`), except in the file's opening: a fixture there is often compared.
 */
function textFor(source, scopes, test, firstTest) {
  const within = (s, group) => s !== group && group.start <= s.start && s.end <= group.end;
  const groups = scopes.filter((s) => s.kind === "group");
  const read = [];
  const setUp = [];
  for (const group of groups.filter((g) => within(test, g))) {
    const inner = scopes.filter((s) => within(s, group));
    const first = inner.find((s) => s.kind === "test" || s.kind === "group");
    const hooks = inner.filter((s) => s.kind.startsWith("before") && !groups.some((g) => within(g, group) && within(s, g)));
    let at = group.start;
    for (const hook of hooks) {
      setUp.push(source.slice(hook.start, hook.end));
      if (hook.start > first.start || within(firstTest, group)) continue;
      read.push(source.slice(at, hook.start));
      at = hook.end;
    }
    read.push(source.slice(at, first.start));
  }
  read.push(source.slice(test.start, test.end));
  return { read: read.join("\n"), setUp: setUp.join("\n") };
}

// Three forms of a fixed sleep: a `new Promise` that only resolves on a timer (a `setTimeout` after other statements is taken
// for a deadline, so it passes), a helper named `sleep`, `delay` or `wait` called with a number, and Playwright's
// `waitForTimeout`. The first two pass where the test has faked `setTimeout`: it moves that clock itself.
const TIMER_PROMISE = new RegExp(
  [
    String.raw`new Promise\b[^(]*\(\s*(?:async\s+)?\(?\s*(\w+)[^()=]*\)?\s*=>\s*\{?\s*(?:void\s+)?`, // the executor, \1 is `resolve`
    String.raw`setTimeout\(\s*(?:\1|\(\)\s*=>\s*(?:\{\s*)?\1\((?:[^()]|\([^()]*\))*\)(?:\s*;?\s*\})?)`, // or a callback
    String.raw`\s*,\s*\d[\d_]*\s*[,)]`, // a number of milliseconds
  ].join(""),
  "g",
);
const HELPER_SLEEP = /(?<![.\w])(sleep|delay|wait)\(\s*\d[\d_]*\s*[,)]/g;
const BROWSER_SLEEP = /\bwaitForTimeout\(/;
const ANY_SLEEP = /\b(?:setTimeout|sleep|delay|wait|waitForTimeout)\(/;

/** The paths of a list file: one per line, `#` starts a comment (a new path says why after it). */
export function listedSleeps(text) {
  return new Set(
    text
      .split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean),
  );
}

/** Why a test file fails the sleep rule, or null. A listed path passes. */
export function sleepLint(file, source, listed) {
  if (listed.has(file) || !sleeps(source)) return null;
  const use = "wait for the state you assert (vi.waitFor, expect.poll, a fake clock)";
  return `waits a fixed number of milliseconds: ${use}; a wait that must be real goes in the repo's fixed-sleeps.list with a reason`;
}

function sleeps(source) {
  if (!ANY_SLEEP.test(source)) return false; // most files: the rest reads the file several times over
  const code = codeOnly(source);
  if (BROWSER_SLEEP.test(code)) return true;
  const promises = [...code.matchAll(TIMER_PROMISE)];
  const helpers = [...code.matchAll(HELPER_SLEEP)];
  if (!promises.length && !helpers.length) return false;
  const clock = readClock(source, code);
  return promises.some((m) => clock.isReal(m.index)) || helpers.some((m) => !clock.isAdvancer(m[1], m.index) && clock.isReal(m.index));
}

const TOKEN = new RegExp(
  [
    String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`,
    // no string starts right after a letter: that is the apostrophe of a JSX text
    String.raw`(?<!\w)(?:"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')`,
    // a regular expression: a `/` where a value starts, so not a division and not the end of a JSX tag
    String.raw`(?=\/)(?<=(?:^|[=(,:;&|?{[+]|(?<![\w)\]])!|=>|\breturn)\s*)\/(?![/*>])(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/`,
    "[`{}]",
  ].join("|"),
  "g",
);
const TEMPLATE_TEXT = /(?:[^`\\$]+|\\[\s\S]|\$(?!\{))*/y;

/** The source with the text of comments, strings, templates and regular expressions blanked; every position stays. */
function codeOnly(source) {
  let code = "";
  const holes = []; // per open `${`, the braces open inside it
  const blank = (to) => {
    code += source.slice(code.length, to).replace(/[^\n]+/g, (text) => " ".repeat(text.length));
  };
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(source); m; m = TOKEN.exec(source)) {
    code += source.slice(code.length, m.index);
    const closesHole = m[0] === "}" && holes.at(-1) === 0;
    if (m[0] === "`" || closesHole) {
      if (closesHole) holes.pop();
      code += m[0];
      TEMPLATE_TEXT.lastIndex = code.length;
      TEMPLATE_TEXT.exec(source);
      blank(TEMPLATE_TEXT.lastIndex);
      const hole = source.startsWith("${", code.length);
      if (hole) holes.push(0);
      code += source.slice(code.length, code.length + (hole ? 2 : 1));
      TOKEN.lastIndex = code.length;
    } else if (m[0] === "{" || m[0] === "}") {
      if (holes.length) holes[holes.length - 1] += m[0] === "{" ? 1 : -1;
    } else {
      blank(TOKEN.lastIndex);
    }
  }
  return code + source.slice(code.length);
}

/** The first position from `from` that closes a bracket opened before it, or that holds `stop` outside every bracket. */
function scan(code, from, stop) {
  const marks = /[()[\]{};]/g;
  marks.lastIndex = from;
  let depth = 0;
  for (let m = marks.exec(code); m; m = marks.exec(code)) {
    if (depth === 0 && m[0] === stop) return m.index;
    if ("([{".includes(m[0])) depth++;
    else if (m[0] !== ";" && --depth < 0) return m.index;
  }
  return code.length;
}

const RUNNER = /(?<![\w$.])(?:(?:it|test|describe)\b(?:\.\w+)*|(?:before|after)(?:Each|All)|onTest(?:Finished|Failed))\s*(?=[(<`])/g;
const NAMED = /\bfunction\*?\s+(\w+)|\b(?:const|let)\s+(\w+)(?::[^;\n]*?)?\s=\s(?:vi\.fn\(\s*)?/g;
const FUNCTION = /(?:async\s+)?function\b/y;
const ARROW = /(?:async\b\s*)?(?:<[^()]*>\s*)?(?:\w+|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)(?:\s*:[^;]*?)?)\s*=>\s*/y;
const FAKE_OR_REAL = /\bvi\s*\.use(Fake|Real)Timers\(/g;

/** Where the calls that start at `at` end: `it.each([…])("name", fn)`, or a table in a template. */
function callEnd(code, at) {
  let end = at;
  for (;;) {
    const next = /\s*(?:\.\w+\s*)*(?:<[^()]*>\s*)?([(`])/y;
    next.lastIndex = end;
    const opened = next.exec(code);
    if (!opened) return end;
    end = opened[1] === "(" ? scan(code, next.lastIndex) + 1 : templateEnd(code, next.lastIndex);
  }
}

function templateEnd(code, from) {
  let at = from;
  while (at < code.length && code[at] !== "`") at = code[at] === "{" ? scan(code, at + 1) + 1 : at + 1;
  return at + 1;
}

function kindOf(call) {
  if (/\bafter|^onTest/.test(call)) return "after";
  if (/\bbefore/.test(call)) return call.includes("All") ? "beforeAll" : "beforeEach";
  return call.includes("describe") ? "group" : "test";
}

/** The end of the function that starts at `from`, or null when what starts there is no function. */
function functionEnd(code, from, declared) {
  let body = from;
  FUNCTION.lastIndex = from;
  if (declared || FUNCTION.test(code)) {
    body = scan(code, code.indexOf("(", from) + 1) + 1;
    while (body < code.length && !(code[body] === "{" && !/[:|&<,]\s*$/.test(code.slice(from, body)))) {
      body = code[body] === "{" ? scan(code, body + 1) + 1 : body + 1;
    }
  } else {
    ARROW.lastIndex = from;
    if (!ARROW.test(code)) return null;
    body = ARROW.lastIndex;
  }
  return code[body] === "{" ? scan(code, body + 1) + 1 : scan(code, body, ";");
}

/** The parts of the file that run on their own: tests, hooks, groups and named functions. The file is the first one. */
function readScopes(code) {
  const scopes = [{ kind: "group", start: 0, end: code.length + 1 }];
  for (const m of code.matchAll(RUNNER)) scopes.push({ kind: kindOf(m[0]), start: m.index, end: callEnd(code, m.index + m[0].trimEnd().length) });
  for (const m of code.matchAll(NAMED)) {
    const end = functionEnd(code, m.index + m[0].length, Boolean(m[1]));
    if (end !== null) scopes.push({ kind: "function", name: m[1] ?? m[2], start: m.index, end });
  }
  scopes.sort((a, b) => a.start - b.start);
  const inside = (s, o) => o !== s && o.start <= s.start && s.end <= o.end;
  // `test.step(` in a test, or a variable named `test`, is part of the test around it; `onTestFinished(` runs after it
  const runs = (o) => o.kind !== "group" && o.kind !== "function";
  return scopes.filter((s) => s.kind === "function" || s.kind === "after" || !scopes.some((o) => runs(o) && inside(s, o)));
}

const HOOKS = ["beforeAll", "beforeEach"];

/** Says of a position whether `setTimeout` is the real one when the code there runs. */
function readClock(source, code) {
  const scopes = readScopes(code);
  const around = (at) => scopes.filter((s) => s.start <= at && at < s.end);
  const ownerOf = (at) => around(at).at(-1);
  const functions = scopes.filter((s) => s.kind === "function");

  // A name means the function declared in the nearest block around it.
  const functionAt = (name, at) => {
    const named = functions.filter((f) => f.name === name);
    for (const f of named) f.block ??= { start: openerOf(code, f.start), end: scan(code, f.start) };
    const seen = named.filter((f) => f.block.start <= at && at < f.block.end);
    return seen.sort((a, b) => a.block.start - b.block.start).at(-1);
  };
  const findUses = (f) => {
    // not a property key: `{ name: 1 }`
    const name = new RegExp(String.raw`(?<![\w$.])${f.name}(?![\w$])(?!(?<=[{,]\s*${f.name})\s*:)`, "g");
    return [...code.matchAll(name)].map((m) => m.index).filter((at) => (at < f.start || at >= f.end) && functionAt(f.name, at) === f);
  };
  const usesOf = (f) => (f.uses ??= findUses(f));

  // Every switch between the clocks, by position: a call of `vi`, or of a function that ends with one (`beforeEach(freeze)` too).
  const switches = [...code.matchAll(FAKE_OR_REAL)].map((m) => {
    const args = source.slice(m.index + m[0].length, scan(code, m.index + m[0].length)).trim();
    return { at: m.index, real: m[1] === "Real" || !fakesTimeout(args), owner: ownerOf(m.index) };
  });
  const isCall = (f, use) => /^\s*\(/.test(code.slice(use + f.name.length)) || /^(?:before|after|onTest)\w+\($/.test(code.slice(ownerOf(use).start, use));
  for (let i = 0; i < switches.length; i++) {
    const { owner, at, real } = switches[i];
    if (owner.kind !== "function" || switches.some((s) => s.owner === owner && s.at > at)) continue;
    for (const use of usesOf(owner).filter((at) => isCall(owner, at))) {
      if (!switches.some((s) => s.at === use)) switches.push({ at: use, real, owner: ownerOf(use) });
    }
  }
  switches.sort((a, b) => a.at - b.at);

  // What the groups around a scope set up before it runs: their own statements, `beforeAll`, `beforeEach`. A hook runs after
  // the earlier kinds, and among its own kind after those of outer groups and those written above it.
  const setUp = (at, scope) => {
    const groups = around(at).filter((s) => s !== scope && (s.kind === "group" || s.kind === "function"));
    const rank = HOOKS.indexOf(scope.kind);
    const ran = (s) => {
      if (rank < 0 || HOOKS.indexOf(s.owner.kind) !== rank) return rank < 0 || HOOKS.indexOf(s.owner.kind) < rank;
      return parentOf(s.owner) !== parentOf(scope) || s.at < at;
    };
    const early = switches.filter(ran);
    const hooks = (kind) => groups.flatMap((group) => early.filter((s) => s.owner.kind === kind && parentOf(s.owner) === group));
    const own = groups.flatMap((group) => early.filter((s) => s.owner === group));
    return [...own, ...hooks("beforeAll"), ...hooks("beforeEach")];
  };
  const parentOf = (scope) => scopes.filter((s) => s !== scope && s.start <= scope.start && scope.end <= s.end).at(-1);

  const isReal = (at, seen = new Set()) => {
    const scope = ownerOf(at);
    const own = switches.filter((s) => s.owner === scope && s.at < at).at(-1);
    if (own) return own.real;
    if (seen.has(scope)) return false; // functions that call each other: the call from outside decides
    if (scope.kind === "function" && usesOf(scope).length) {
      const next = new Set(seen).add(scope);
      return usesOf(scope).some((use) => isReal(use, next));
    }
    const hooks = scope.kind === "group" ? switches.filter((s) => s.owner.kind.startsWith("before") && parentOf(s.owner) === scope) : [];
    return [...setUp(at, scope), ...hooks].at(-1)?.real ?? true;
  };

  // A file's own `sleep`, `delay` or `wait` that advances the fake clock is no sleep, wherever the clock was faked. One that
  // also has a timer to wait on (`vi.isFakeTimers() ? … : …`) sleeps where the clock is real.
  const isAdvancer = (name, at) => {
    const f = functionAt(name, at);
    if (f === undefined) return false;
    const body = code.slice(f.start, f.end).replace(`${name}(`, ""); // `function wait(` is no call
    return body.includes("vi.advanceTimersByTime") && !ANY_SLEEP.test(body);
  };
  return { isReal, isAdvancer };
}

/** The position after the bracket that opens the block around `at`, 0 for the file. */
function openerOf(code, at) {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (")]}".includes(code[i])) depth++;
    else if ("([{".includes(code[i]) && --depth < 0) return i + 1;
  }
  return 0;
}

function fakesTimeout(args) {
  if (args === "") return true;
  return args.startsWith("{") && (!/\btoFake\b/.test(args) || /["']setTimeout["']/.test(args));
}
