#!/usr/bin/env node
/**
 * CI SKIP COMPLETENESS — the `ci-skips` row in scripts/gates.sh.
 *
 * WHY THIS EXISTS. In the repo this came from, the main branch's CI run was red
 * for SEVEN consecutive pushes on one gate that launches a browser through
 * `@playwright/test`. Browsers were deliberately absent from CI there, and
 * sibling gates sat in CI_SKIP_NAMES saying so in their own words. That gate
 * needed the same exemption and never got it.
 *
 * It could not be caught locally, and that is the point. The gates command and
 * `bash scripts/gates.sh --ci` are two different gate sets, and this failure
 * exists only in the second: on a developer machine the browser is installed,
 * so the gate passes BY CONSTRUCTION. Nobody runs the --ci variant locally,
 * because locally it would tell you nothing new.
 *
 * So "which gates need a browser" was derived in two places — implicitly, by a
 * gate importing a browser driver, and explicitly, in a hand-maintained array —
 * and the two could disagree silently on every machine that could have
 * noticed. The cure is a mechanical link rather than a collapse, because the
 * array carries a written reason per entry that the import cannot express.
 *
 * THE RULE, one direction only: a gate whose script imports `@playwright` MUST
 * be named in CI_SKIP_NAMES. The converse is deliberately NOT asserted — a gate
 * may be skipped for an unrelated reason (it reads a per-worktree stamp a fresh
 * clone cannot have, or it costs too much).
 *
 * It assumes what the installed CI workflow does: no browser download. A repo
 * whose CI does install browsers has no use for the first rule and should say
 * so by removing it, not by listing skips that are not skipped.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// The parse of gates.sh's arrays lives in ONE place — see that file's header for
// why this is an import rather than a second regex reader.
import { arrayOf, commands, NAMES } from './lib/gate-names.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')).scripts ?? {};

// Empty is this list's intended end state, so it is read as a legal value.
const skips = new Set(arrayOf('CI_SKIP_NAMES', { allowEmpty: true }));
const CMDS = commands();

if (CMDS.length !== NAMES.length) {
  console.error(`ci-skips: NAMES (${NAMES.length}) and CMDS (${CMDS.length}) disagree — fix gates.sh first.`);
  process.exit(1);
}

/**
 * What each manager does with `<pm> <word>`, because only one of those readings
 * is a hop through package.json:
 *  - `<pm> run <script>` and `<pm> run-script <script>` run the package.json
 *    script, for all four. Flags between `run` and the script (`npm run -s x`)
 *    are skipped, not captured.
 *  - bun: `bun <word>` WITHOUT `run` is never a script. `bun test`, `bun dedupe`
 *    and `bun install` are bun's own built-ins and must not resolve to a script
 *    of the same name; `bun x` is bunx.
 *  - npm: bare `npm test|start|stop|restart` are documented aliases that run the
 *    script of that name; every other bare `npm <word>` is a built-in.
 *  - pnpm and yarn: a bare `<pm> <word>` runs the script unless the word is one
 *    of the manager's own commands (BUILTIN below), plus the same four aliases.
 * Known limit: a flag that takes a value (`pnpm run --filter pkg x`) is skipped
 * as one token, so the value is read as the script name. That usually fails to
 * resolve, but it resolves to the WRONG script when the value is also a script's
 * name: `pnpm run --filter test x` resolves to the script named `test`.
 */
const LIFECYCLE = new Set(['test', 'start', 'stop', 'restart']);
const BUILTIN = {
  pnpm: new Set(
    'add install i update up upgrade remove rm uninstall dedupe exec dlx publish pack link ln unlink list ls outdated audit prune rebuild rb store init why config c patch patch-commit patch-remove fetch env create import deploy licenses recursive server setup self-update root bin cache approve-builds help'.split(
      ' ',
    ),
  ),
  yarn: new Set(
    'add audit autoclean bin cache check config constraints create dedupe dlx exec explain generate-lock-entry global help import info init install licenses link list login logout node npm outdated owner pack patch plugin policies publish rebuild remove set tag team unlink unplug up upgrade upgrade-interactive version versions why workspace workspaces'.split(
      ' ',
    ),
  ),
};

/** A gate command with one hop through package.json, where the manager really takes it:
 *  becomes that script's own text; anything else is itself. */
function resolveCmd(cmd) {
  const m = cmd.match(/(?<![\w-])(bun|pnpm|npm|yarn)((?:\s+[^\s&|;]+)*)/);
  if (!m) return cmd;
  const pm = m[1];
  const tokens = m[2].split(/\s+/).filter(Boolean);
  let i = 0;
  const skipFlags = () => {
    while (tokens[i]?.startsWith('-')) i++;
  };
  skipFlags();
  let explicit = false;
  if (tokens[i] === 'run' || tokens[i] === 'run-script') {
    explicit = true;
    i++;
    skipFlags();
  }
  const name = tokens[i];
  if (!name || !/^[\w:-]+$/.test(name)) return cmd;
  const isScript =
    explicit || (pm !== 'bun' && LIFECYCLE.has(name)) || ((pm === 'pnpm' || pm === 'yarn') && !BUILTIN[pm].has(name));
  return isScript && Object.hasOwn(pkg, name) && pkg[name] ? pkg[name] : cmd;
}

/** Resolve a gate command to the script file it ultimately runs. */
function scriptFileFor(cmd) {
  const file = resolveCmd(cmd).match(/(scripts\/[\w.-]+\.(?:js|mjs|cjs|ts|sh))/);
  return file ? file[1] : null;
}

const violations = [];
for (let i = 0; i < NAMES.length; i++) {
  const file = scriptFileFor(CMDS[i]);
  if (!file) continue;
  let src;
  try {
    src = readFileSync(file, 'utf8');
  } catch {
    continue; // a gate whose file we cannot resolve is not this check's business
  }
  // Match an IMPORT STATEMENT, not any mention. The first version of this line
  // matched a bare occurrence and so flagged THIS FILE, whose detection pattern
  // necessarily contains the string it looks for. A detector that trips on its
  // own source is the instrument being misaimed rather than the code being wrong.
  // `[^'";]*` rather than `[^\n]*` between `import` and `from`: a formatter wraps a
  // long import over several lines (`import {\n\ttest,\n\texpect,\n} from "@playwright/test"`).
  const needsBrowser =
    /^\s*import\s[^'";]*from\s*['"]@playwright/m.test(src) ||
    /^\s*(?:const|let|var)\s[^'";]*=\s*require\(\s*['"]@playwright/m.test(src);
  if (needsBrowser && !skips.has(NAMES[i])) violations.push({ name: NAMES[i], file });
}

if (violations.length > 0) {
  console.error('ci-skips: a gate that launches a browser is NOT in CI_SKIP_NAMES.\n');
  for (const v of violations) {
    console.error(`  ${v.name}  (${v.file} imports @playwright)`);
  }
  console.error(
    '\nThe CI workflow installs no browser, so this gate will fail EVERY CI run for a' +
      '\ntrue reason that means nothing there — and it cannot fail locally, because the' +
      '\nbrowser is installed here. Add it to CI_SKIP_NAMES in scripts/gates.sh, with a' +
      '\nwritten reason at the same position in CI_SKIP_WHY.',
  );
  process.exit(1);
}

// ── SECOND RULE: a verifier that is not a gate does not exist ──────────────
//
// In the repo this came from, a type check over the tests sat RED for weeks —
// three real type errors — while every reported gate run was honest and green,
// because it was a package.json script nobody had registered in NAMES. The same
// shape had bitten before: two differently-named lint scripts, one of them red
// for 36 commits while "lint clean" was reported.
//
// So every `check:*` / `lint:*` script must either be reachable from CMDS or be
// named here with a reason. The exemptions are things that are not verifiers.
// Ships EMPTY. An entry is a script name and why it is not a check, e.g. a
// watch mode that never exits. (`:fix` and `:write` scripts are skipped by name below.)
/** @type {Record<string, string>} */
const NOT_A_VERIFIER = {};

// A script whose name ENDS in `:fix` or `:write` rewrites files and cannot sit red, so it is
// not counted. The suffix is anchored: `lint:fixtures` and `check:fix-me` still count. `:format`
// is not on the list because `check:format` is a real check. The skipped names are printed
// in the green line below.
const FIXER = /:(?:fix|write)$/;
const cmdText = CMDS.join(' ');
const verifiers = Object.keys(pkg).filter((n) => /^(check|lint):/.test(n));
const fixers = verifiers.filter((n) => FIXER.test(n) && !cmdText.includes(n));
const ungated = verifiers.filter((n) => !cmdText.includes(n) && !FIXER.test(n) && !(n in NOT_A_VERIFIER));

if (ungated.length > 0) {
  console.error('ci-skips: a verifier exists that no gate runs.\n');
  for (const n of ungated) console.error(`  package.json script: ${n}`);
  console.error(
    '\nA check nothing runs is a check that does not exist — it can sit red for' +
      '\nweeks while every gate run is honest and green. Register it in NAMES/CMDS' +
      '\nin scripts/gates.sh, or name it in NOT_A_VERIFIER in' +
      '\nscripts/check-ci-skips.mjs with the reason it is not a check.',
  );
  process.exit(1);
}

// ── THIRD RULE: a check SCRIPT that no gate runs does not exist either ─────
//
// The second rule keys on package.json script NAMES, and that is a hole with a
// measured instance: a check script was written, committed, and documented as a
// gate with no package.json entry at all — so the rule above never looked at
// it, and this file printed "no ungated verifier" over a gate that ran nowhere.
// A verifier becomes invisible the moment it exists as a FILE, not the moment
// it acquires a script alias.
//
// So: every `scripts/check-*` must be reachable from CMDS, or be named below.
/** @type {Record<string, string>} */
const NOT_A_GATE_SCRIPT = {
  'check-gates.sh':
    'the pre-push HOOK, not a gate row. It verifies that the gate run stamped the current HEAD — running it as a gate would assert that the run containing it had already finished.',
};

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const resolvedCmds = CMDS.map(resolveCmd).join(' ');

const unrunScripts = readdirSync(scriptsDir)
  .filter((f) => /^check-.*\.(js|mjs|cjs|ts|sh)$/.test(f))
  .filter((f) => !resolvedCmds.includes(f) && !(f in NOT_A_GATE_SCRIPT));

if (unrunScripts.length > 0) {
  console.error('ci-skips: a check script exists that no gate row runs.\n');
  for (const f of unrunScripts) console.error(`  scripts/${f}`);
  console.error(
    '\nIt will never run, and its absence looks exactly like coverage: the gate set' +
      '\nprints green having never invoked it. Add it to NAMES/CMDS in scripts/gates.sh,' +
      '\nor name it in NOT_A_GATE_SCRIPT in scripts/check-ci-skips.mjs with the reason' +
      '\nit is not a gate.',
  );
  process.exit(1);
}

console.log(
  `ci-skips: ${NAMES.length} gates checked, ${skips.size} CI skips declared, no browser gate ` +
    'unskipped, no ungated verifier, every scripts/check-* reached by a gate row' +
    (fixers.length ? `; not counted as verifiers (they rewrite files): ${fixers.join(', ')}.` : '.'),
);
