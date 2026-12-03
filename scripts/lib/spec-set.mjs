/**
 * WHICH FILES ARE THE HOST'S E2E SPECS: one derivation, read by the `red-arms`
 * gate at gate time AND by the installer (for the browser-reach rows it
 * writes into `scripts/lib/browser-reach.mjs`). Two copies of this question
 * would not crash, they would DISAGREE: the installer would watch one directory while the gate held another,
 * and a host whose Playwright `testDir` is not `tests/e2e` read `skip` forever
 * (the gate counted zero specs, so it measured nothing and said so quietly).
 *
 * PURE ON PURPOSE: no imports, no git, no config execution. The config is read
 * as TEXT, never imported: a gate that ran the host's `playwright.config.ts`
 * would run the host's code (and its env, and its webServer) to answer a
 * question about file names. The cost of reading text is that some spellings
 * cannot be read, and for those this module says so (`unreadable`) rather than
 * guessing; see below.
 *
 * WHAT IT READS, in `playwright.config.*` / `playwright.<x>.config.*` at the
 * repo root (the same files the installer's reach rows name):
 *   - `testDir`:   a string literal. Top level and per-`projects` entries alike.
 *   - `testMatch`: a string glob, a regex literal, or an array of those.
 * Every `testDir` and every `testMatch` found is UNIONED (the cross product),
 * across every config. That is over-broad where one project's dir pairs with
 * another project's pattern, on purpose: a spec the gate counts that Playwright
 * would not run is a loud, fixable false alarm; a spec Playwright runs that the
 * gate does not count is the silent skip this module exists to end.
 *
 * WHAT A SPEC IS when a key is missing, matching Playwright:
 *   - neither key anywhere (or no config): `tests/e2e/**` named `*.spec.ts`.
 *     This is repo-gates' own convention and the pre-existing behaviour.
 *   - `testDir` without `testMatch`: Playwright's default pattern, any
 *     `*.spec|test.[cm]?[jt]sx?` under that dir.
 *   - `testMatch` without `testDir`: Playwright's default dir, the config's
 *     own (the repo root).
 * The config's ignore patterns are NOT subtracted: over-broad, loud, same argument.
 *
 * WHAT IT REFUSES TO GUESS (`unreadable`, one line each, naming the config):
 * a `testDir` or `testMatch` that is not a plain literal (a variable, a call, a
 * template with `${}`, `new RegExp(...)`, shorthand); a glob using `!(...)`; a
 * config naming neither key that spreads or merges another config, which could
 * hide either. The gate FAILS CLOSED on any of these. Falling back to
 * `tests/e2e` is precisely the defect, and `skip` would hide it again. The
 * way out is the override below, or writing the key as a literal.
 *
 * THE OVERRIDE: `RED_ARMS_SPECS`, a comma-separated list of repo-relative globs
 * (`playwright/tests/**\/*.pwtest.ts,e2e/**\/*.ts`). When set it IS the spec set
 * and the config is not read at all.
 *
 * KNOWN BLIND SPOT: comments are stripped with a small string-aware scanner. A
 * regex literal that contains a quote character (`/["']/`) can unbalance it.
 * It is a testMatch/testDir read, where that spelling is very unlikely; the
 * outcome is a misread that surfaces as `unreadable` or an over-broad set.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_DIR = 'tests/e2e';
const DEFAULT_MATCH = { kind: 'glob', src: '**/*.spec.ts' };
// Playwright's own default testMatch: `**/*.@(spec|test).?(c|m)[jt]s?(x)`.
const PLAYWRIGHT_MATCH = { kind: 'glob', src: '**/*.@(spec|test).?(c|m)[jt]s?(x)' };
export const OVERRIDE_ENV = 'RED_ARMS_SPECS';

/** Config files at the repo root: `playwright.config.ts`, `playwright.ci.config.mjs`, ... */
const CONFIG_RE = /^playwright(?:\.[\w-]+)?\.config\.(?:ts|js|mjs|cjs|mts|cts)$/;

/**
 * Blank out `//` and `/* *\/` comments, keeping strings (and the length of
 * everything) intact so a snippet in a message is the host's own text.
 */
function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && n === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** `t` with the INSIDE of every string literal blanked, quotes and offsets kept, except a string that IS the key (`'testDir': ...`). */
function maskStrings(t, key) {
  let out = '';
  for (let i = 0; i < t.length; ) {
    const c = t[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < t.length && t[j] !== c) j += t[j] === '\\' ? 2 : 1;
      const inner = t.slice(i + 1, j);
      out += c + (inner === key ? inner : ' '.repeat(inner.length)) + (j < t.length ? c : '');
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** A string literal at `i` (no `${}` in a template). Returns `{ value, end }` or null. */
function stringAt(t, i) {
  const q = t[i];
  if (q !== '"' && q !== "'" && q !== '`') return null;
  let j = i + 1;
  let value = '';
  while (j < t.length && t[j] !== q) {
    if (t[j] === '\\') {
      value += t[j + 1] ?? '';
      j += 2;
    } else {
      if (q === '`' && t[j] === '$' && t[j + 1] === '{') return null;
      value += t[j++];
    }
  }
  return j < t.length ? { value, end: j + 1 } : null;
}

/** A regex literal at `i`. Returns `{ src, flags, end }` or null. */
function regexAt(t, i) {
  if (t[i] !== '/') return null;
  let j = i + 1;
  let inClass = false;
  for (; j < t.length; j++) {
    const c = t[j];
    if (c === '\n') return null;
    if (c === '\\') j++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) break;
  }
  if (t[j] !== '/' || j === i + 1) return null;
  let k = j + 1;
  while (/[a-z]/.test(t[k] ?? '')) k++;
  return { src: t.slice(i + 1, j), flags: t.slice(j + 1, k), end: k };
}

const skipWs = (t, i) => {
  while (/\s/.test(t[i] ?? '')) i++;
  return i;
};

/** Is what follows a value a clean end of the property: `,` `}` `]` or end of text? */
const endsValue = (t, i) => {
  const k = skipWs(t, i);
  return k >= t.length || t[k] === ',' || t[k] === '}' || t[k] === ']';
};

/**
 * Every `key:` property in `t`, parsed with `parseValue(t, i) -> { value, end } | null`.
 * `{ values, bad }`: `bad` holds a snippet for each occurrence whose value could not be read.
 * A `.key` property access is not a property, and `key,` / `key }` is the shorthand
 * (a variable) and is reported as unreadable.
 */
function propertiesOf(t, key, parseValue) {
  const values = [];
  const bad = [];
  // Keys are FOUND in a copy whose string contents are blanked (a `testDir: x` inside a
  // string is not a key) and VALUES are read from the real text, at the same offsets.
  const masked = maskStrings(t, key);
  const re = new RegExp(`(?<![.\\w$])['"\`]?${key}['"\`]?(?![\\w$])`, 'g');
  for (let m = re.exec(masked); m; m = re.exec(masked)) {
    const after = skipWs(t, m.index + m[0].length);
    const snippet = () =>
      t
        .slice(m.index, Math.min(t.length, m.index + 60))
        .split('\n')[0]
        .trim();
    if (t[after] !== ':') {
      // `testDir,` / `testDir }` is a variable. Anything else (an import, a type) is not a property.
      if (t[after] === ',' || t[after] === '}') bad.push(`${key} as shorthand for a variable (${snippet()})`);
      continue;
    }
    const v = parseValue(t, skipWs(t, after + 1));
    if (v && endsValue(t, v.end)) values.push(...v.value);
    else bad.push(`${key} is not a plain literal (${snippet()})`);
  }
  return { values, bad };
}

const parseDir = (t, i) => {
  const s = stringAt(t, i);
  return s ? { value: [s.value], end: s.end } : null;
};

function parseOneMatch(t, i) {
  const s = stringAt(t, i);
  if (s) return { value: { kind: 'glob', src: s.value }, end: s.end };
  const r = regexAt(t, i);
  if (r) {
    try {
      new RegExp(r.src, r.flags);
    } catch {
      return null;
    }
    return { value: { kind: 'regex', src: r.src, flags: r.flags }, end: r.end };
  }
  return null;
}

const parseMatch = (t, i) => {
  if (t[i] !== '[') {
    const one = parseOneMatch(t, i);
    return one && { value: [one.value], end: one.end };
  }
  const items = [];
  let k = skipWs(t, i + 1);
  while (t[k] !== ']') {
    const one = parseOneMatch(t, k);
    if (!one) return null;
    items.push(one.value);
    k = skipWs(t, one.end);
    if (t[k] === ',') k = skipWs(t, k + 1);
    else if (t[k] !== ']') return null;
  }
  return { value: items, end: k + 1 };
};

/**
 * A glob to a RegExp over a `/`-separated path: `**`, `*`, `?`, `{a,b}`, `[abc]`
 * and the extglobs `@(a|b)` `?(a|b)` `*(a|b)` `+(a|b)`. Throws on `!(...)`.
 */
export function globToRegExp(glob) {
  let re = '';
  const stack = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const n = glob[i + 1];
    if (c === '*' && n === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if ('@?*+!'.includes(c) && n === '(') {
      if (c === '!') throw new Error('a !(...) glob');
      stack.push({ close: ')', suffix: { '@': '', '?': '?', '*': '*', '+': '+' }[c], ext: true });
      re += '(?:';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      stack.push({ close: ')', suffix: '' });
      re += '(?:';
    } else if (c === '}' || (c === ')' && stack.at(-1)?.ext)) {
      const top = stack.pop();
      re += top ? `)${top.suffix}` : `\\${c}`;
    } else if (c === ',' && stack.at(-1) && !stack.at(-1).ext) re += '|';
    else if (c === '|' && stack.at(-1)?.ext) re += '|';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        re += glob.slice(i, end + 1);
        i = end;
      }
    } else re += c.replace(/[\\^$.|+()[\]{}]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

/** `a/./b/`, `./x`, `x/` to `a/b`, `x`: the form `git ls-files` and a path prefix compare in. */
const cleanDir = (d) => {
  const parts = d
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.');
  return parts.length === 0 ? '.' : parts.join('/');
};

/** A matcher's test over a repo-relative path `p` under `dir`. */
function matcherTest(m, dir) {
  if (m.kind === 'regex') {
    const re = new RegExp(m.src, m.flags);
    return (p) => re.test(`/${p}`);
  }
  const re = globToRegExp(m.src);
  const base = !m.src.includes('/');
  const strip = cleanDir(m.src.replace(/^\.\//, ''));
  const rootRe = base ? null : globToRegExp(strip);
  return (p) => {
    const under = dir === '.' ? p : p.slice(dir.length + 1);
    if (base) return re.test(p.slice(p.lastIndexOf('/') + 1));
    return re.test(under) || (rootRe ? rootRe.test(p) : false);
  };
}

const underDir = (p, dir) => dir === '.' || p === dir || p.startsWith(`${dir}/`);

/**
 * The spec set of the host at `root`.
 *
 * @returns {{
 *   source: 'default' | 'config' | 'env',
 *   dirs: string[],
 *   configs: { file: string, dirs: string[], matches: string[] }[],
 *   unreadable: string[],
 *   describe: string,
 *   isSpec: (repoRelativePath: string) => boolean,
 * }}
 */
export function specSet(root, env = process.env) {
  const raw = (env[OVERRIDE_ENV] ?? '').trim();
  if (raw !== '') {
    const globs = raw
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    const unreadable = [];
    const tests = [];
    for (const g of globs) {
      try {
        const re = globToRegExp(cleanDir(g));
        tests.push((p) => re.test(p));
      } catch (err) {
        unreadable.push(`${OVERRIDE_ENV} entry "${g}": ${err.message}`);
      }
    }
    return {
      source: 'env',
      dirs: ['.'],
      configs: [],
      unreadable,
      describe: `${OVERRIDE_ENV}=${globs.join(',')}`,
      isSpec: (p) => tests.some((t) => t(p)),
    };
  }

  let files = [];
  try {
    files = readdirSync(root)
      .filter((f) => CONFIG_RE.test(f) && existsSync(join(root, f)))
      .sort();
  } catch {
    files = [];
  }

  const unreadable = [];
  const configs = [];
  const scopes = [];
  for (const file of files) {
    const text = stripComments(readFileSync(join(root, file), 'utf8'));
    const dirs = propertiesOf(text, 'testDir', parseDir);
    const matches = propertiesOf(text, 'testMatch', parseMatch);
    const bad = [...dirs.bad, ...matches.bad];
    for (const b of bad) unreadable.push(`${file}: ${b}`);
    for (const m of matches.values) {
      if (m.kind === 'glob') {
        try {
          globToRegExp(m.src);
        } catch (err) {
          unreadable.push(`${file}: testMatch "${m.src}" is ${err.message}`);
        }
      }
    }
    const namesNeither = dirs.values.length === 0 && matches.values.length === 0 && bad.length === 0;
    if (
      namesNeither &&
      /\.\.\.\s*(?!devices\b)[\w$]|\bmergeConfigs?\b/.test(text.replace(/\.\.\.\s*process\.env/g, ''))
    ) {
      unreadable.push(
        `${file}: names neither testDir nor testMatch but spreads or merges another config, which may set them`,
      );
    }
    if (dirs.values.length === 0 && matches.values.length === 0) continue;
    const d = [...new Set(dirs.values.map(cleanDir))];
    configs.push({
      file,
      dirs: d,
      matches: matches.values.map((m) => (m.kind === 'regex' ? `/${m.src}/${m.flags}` : m.src)),
    });
    scopes.push({
      dirs: d.length > 0 ? d : ['.'],
      matchers: matches.values.length > 0 ? matches.values : [PLAYWRIGHT_MATCH],
    });
  }

  if (scopes.length === 0) {
    const isSpec = (p) => underDir(p, DEFAULT_DIR) && matcherTest(DEFAULT_MATCH, DEFAULT_DIR)(p);
    return {
      source: 'default',
      dirs: [DEFAULT_DIR],
      configs,
      unreadable,
      describe: `${DEFAULT_DIR}/**/*.spec.ts (no testDir or testMatch in a Playwright config)`,
      isSpec,
    };
  }

  const tests = [];
  for (const s of scopes) {
    for (const dir of s.dirs) for (const m of s.matchers) tests.push([dir, matcherTest(m, dir)]);
  }
  const dirs = [...new Set(scopes.flatMap((s) => s.dirs))];
  return {
    source: 'config',
    dirs,
    configs,
    unreadable,
    describe: configs
      .map(
        (c) =>
          `${c.file}: testDir ${c.dirs.length ? c.dirs.join(', ') : '(default: repo root)'}, testMatch ${c.matches.length ? c.matches.join(', ') : '(Playwright default)'}`,
      )
      .join('; '),
    isSpec: (p) => tests.some(([dir, t]) => underDir(p, dir) && t(p)),
  };
}
