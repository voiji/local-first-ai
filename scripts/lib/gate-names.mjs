/**
 * THE GATE SET, PARSED ONCE — `scripts/gates.sh` is the only place the set is
 * written down, and this is the only place that parse is written down.
 *
 * `scripts/check-ci-skips.mjs` needs the arrays, to assert that a
 * browser-launching gate is named in CI_SKIP_NAMES. The next check that needs
 * them (say, one refusing a reference to a gate that does not exist) imports
 * this file too. Two regex readers of one shell array is a duplicate
 * derivation sitting inside the machinery built to catch that class — so the
 * parse lives here.
 *
 * It throws rather than returning empty: a reader that silently learned zero
 * gate names would pass every membership check it was asked, which is the
 * vacuous-oracle shape.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATES_SH = join(dirname(fileURLToPath(import.meta.url)), '..', 'gates.sh');

const gates = readFileSync(GATES_SH, 'utf8');

/**
 * One `NAME=(a b c)` array out of gates.sh, by name.
 *
 * It reads the whole LINE and then refuses anything it cannot read unambiguously,
 * rather than stopping at the first `)`. That earlier shape had a silent ceiling:
 * `NAMES=(a b) # (see foo)` yielded a short but perfectly valid-looking list, and
 * a membership check against a truncated gate set passes for the wrong reason.
 *
 * An EMPTY array throws unless the caller says empty is a legal state.
 * CI_SKIP_NAMES is the one array where it is: every gate runnable in CI is that
 * list's intended end state, and it ships that way.
 *
 * @param {string} name
 * @param {{ allowEmpty?: boolean }} [opts]
 * @returns {string[]}
 */
export const arrayOf = (name, { allowEmpty = false } = {}) => {
  const m = gates.match(new RegExp(`^${name}=\\((.*)$`, 'm'));
  if (!m) throw new Error(`gates.sh no longer declares ${name} — this check cannot verify anything`);
  const close = m[1].indexOf(')');
  if (close === -1)
    throw new Error(`gates.sh's ${name} array spans lines — this parser reads one line and will not guess`);
  const rest = m[1].slice(close + 1).trim();
  if (rest !== '')
    throw new Error(
      `gates.sh's ${name} line carries "${rest}" after the closing paren — this parser ` +
        'cannot tell the array from it, and a short list would read as the whole gate set',
    );
  const out = m[1].slice(0, close).trim().split(/\s+/).filter(Boolean);
  if (out.length === 0 && !allowEmpty) throw new Error(`gates.sh declares ${name} EMPTY — nothing to check against`);
  return out;
};

/** CMDS entries are quoted shell strings, one per line, in NAMES order. */
export const commands = () => {
  const block = gates.match(/^CMDS=\(([\s\S]*?)^\)/m);
  if (!block) throw new Error('gates.sh no longer declares CMDS in the expected shape');
  return [...block[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
};

export const NAMES = arrayOf('NAMES');
