/**
 * CommonMark FENCED-BLOCK SCANNER — the one derivation of "is this line quoted".
 *
 * WHY IT IS A MODULE. A gate that scans markdown prose for a shape must exempt
 * a QUOTATION of that shape, because its own verdict file has to print the
 * thing it refuses. The origin repo has two such gates (one for placeholder
 * markers, one for undone-item bullets). Two copies of a fence rule would be
 * one fact with two derivations, free to disagree, so it is extracted rather
 * than duplicated.
 *
 * WHY THE RULE IS CommonMark's AND NOT "a line starting with three backticks".
 * Every relaxation tried here turned out to exempt something that RENDERS as an
 * ordinary paragraph, which destroys the only argument an escape hatch has — "a
 * fence is visible in review". The four defects two review passes found against
 * the first two spellings of this rule in the origin repo:
 *
 *   1. A 4-backtick block wrapping a 3-backtick line — the ORDINARY way to quote
 *      a fence, so reachable by accident — toggled a boolean three times. Two
 *      such blocks summed to even, the file ended "not fenced" so no
 *      unterminated-fence refusal fired, and every line BETWEEN them went
 *      silently exempt. Hence: record the delimiter's CHARACTER and LENGTH, and
 *      close only on the same character, at least as long, with nothing after it.
 *   2. An indented ``` pair (4+ spaces) exempted prose that renders as a
 *      paragraph. Hence: fewer than 4 leading spaces.
 *   3. A marker sharing the OPENING delimiter line was never scanned, because
 *      the toggle `continue`d first. Hence: the opening line is NOT exempt, and
 *      a marker in an info string is a marker in prose.
 *   4. A paragraph beginning with inline code — ```` ```token``` ```` — opened a
 *      fence over the visible text under it. CommonMark forbids a backtick in a
 *      BACKTICK fence's info string for exactly this reason. Tilde fences carry
 *      no such restriction, so `~~~quote~~~` legitimately opens one.
 *
 * AN UNTERMINATED FENCE IS A REFUSAL, NOT AN EXEMPTION. A file that ends inside
 * one would otherwise silence every line after it. Callers report it; this
 * module only reports WHERE, and still marks those lines exempt so the caller
 * gets one honest failure rather than a cascade of ones it cannot trust.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It does not exempt inline backticks: a table
 * cell carries those trivially, and a cell reading `PENDING` — or a bullet whose
 * text is wrapped in them — is the exact shape both callers refuse. It does not
 * parse anything else about markdown; it answers one question per line.
 */

/**
 * CommonMark's opening-fence shape: up to 3 leading spaces, then 3+ of one
 * delimiter character, then an optional info string.
 */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** Defect 4: a backtick fence's info string may not contain a backtick. */
const opensFence = (m) => m[1][0] === '~' || !m[2].includes('`');

/**
 * Which lines of a markdown file are inside a fenced code block.
 *
 * @param {string[]} lines the file, split on '\n'
 * @returns {{ exempt: Set<number>, unterminatedAt: number | null }}
 *   `exempt` holds 0-based indices of lines that are fenced CONTENT or the
 *   CLOSING delimiter. The OPENING delimiter line is never exempt — its info
 *   string is prose. `unterminatedAt` is the 1-based line number of a fence the
 *   file never closed, or null.
 */
export function fencedLines(lines) {
  const exempt = new Set();
  /** null when outside a fence; otherwise the OPEN delimiter's char and length. */
  let open = null;
  let openedAt = 0;

  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(lines[i]);

    if (open) {
      exempt.add(i);
      if (fence && fence[1][0] === open.char && fence[1].length >= open.len && !fence[2].trim()) {
        open = null;
      }
      continue;
    }

    if (fence && opensFence(fence)) {
      open = { char: fence[1][0], len: fence[1].length };
      openedAt = i + 1;
    }
  }

  return { exempt, unterminatedAt: open ? openedAt : null };
}
