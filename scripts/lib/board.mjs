/**
 * THE BOARD, as the gates read it — one module, because it is one fact.
 *
 * WHERE THE BOARD LIVES. Open work lives in `bd` (beads): one issue per open
 * row, labelled `board`, its four cells in the issue's metadata. In the repo
 * this came from it used to be the four-column tables of a Markdown file,
 * parsed out of prose; nearly every defect that board's reader ever had was a
 * defect of reading Markdown, which is why the cells are metadata now.
 *
 * WHY THE GATES READ A SNAPSHOT AND NOT `bd`. `bd`'s store is a Dolt database
 * under `.beads/` that git does not carry; it syncs through `refs/dolt/data`.
 * A CI runner is a fresh clone with neither `bd` nor that ref, and the
 * `pre-merge-commit` hook must judge the MERGED TREE, not whatever the shared
 * database holds that minute. So the board is projected into a tracked file,
 * `docs/board.jsonl`, and every gate that judges the board reads that file:
 *
 *   - it is in the tree being merged, so a board change is in the diff that
 *     causes it and review sees it, as an edit to a Markdown board would be;
 *   - it reads the same in CI, in a hook and on a laptop;
 *   - `scripts/board-sync.mjs` (gate row `board-sync`) is the ONE place that
 *     compares it with `bd`, and says loudly when it cannot.
 *
 * THE SNAPSHOT'S SHAPE IS THIS FILE'S CONTRACT. One JSON object per line, keys
 * in `SNAPSHOT_KEYS` order, one line per OPEN issue carrying the `board` label,
 * sorted by id, LF-terminated. `serializeSnapshot` is the only writer and
 * `parseSnapshot` the only reader, and the reader REFUSES anything the writer
 * would not have produced — an unknown key, a missing key, a non-string cell,
 * an out-of-order or duplicated id. A hand-edited snapshot that parses "close
 * enough" is the lookalike-predicate defect: a check that accepts something
 * shaped like the real thing.
 *
 * THE FOUR CELLS ARE STORED VERBATIM: every backtick kept. That is
 * load-bearing — the condition cell's backticks are what the MALFORMED check
 * reads, and a `-> board:` phrase quoted from a cell must still match it.
 */

/** The tracked projection every board gate reads. */
export const BOARD_SNAPSHOT = 'docs/board.jsonl';

/**
 * The branch board writes are made on — this repo's trunk, as the installer
 * found it (the remote's default branch, else whichever of main/master
 * exists). Compared with the FULL ref `headBranch` in `./git-env.mjs` reads,
 * so a tag of the same name cannot pass for it.
 */
export const MAIN_BRANCH = 'main';

/**
 * What to do about a snapshot that is missing, malformed or wrong — which
 * depends on WHERE the reader is. Board writes are made on the main branch
 * only (`docs/PARKED.md`, "Board writes happen on the main branch only"), so the
 * main-branch remedy (regenerate from bd) is the one instruction a lane must
 * not be given. One function, because four refusals in three gates print it.
 *
 * @param {boolean} onMain  `headBranch(root).branch === MAIN_BRANCH`
 * @returns {string[]}
 */
export function snapshotRemedy(onMain) {
  return onMain
    ? ['  → regenerate it from bd (`node scripts/board-sync.mjs --write`) and commit it; never hand-edit it.']
    : [
        `  → a lane does not write the board (board-sync --write refuses off ${MAIN_BRANCH}). Restore`,
        `    ${MAIN_BRANCH}'s copy (\`git checkout ${MAIN_BRANCH} -- ${BOARD_SNAPSHOT}\`), and list any board`,
        "    change under `## Board changes owed` in this lane's report (docs/PARKED.md).",
      ];
}
/** The label that makes a `bd` issue a board row. Membership is this and nothing else. */
export const BOARD_LABEL = 'board';
/** A board row that is a question only the owner can answer. */
export const NEEDS_HUMAN_LABEL = 'needs-human';

/** The four cells, and the metadata key each lives under in `bd`. */
export const CELL_KEYS = /** @type {const} */ ({
  what: 'board.what',
  default: 'board.default',
  cost: 'board.cost',
  condition: 'board.condition',
});
/** Provenance a migrated row carries; optional, and never read as a cell. */
export const PROVENANCE_KEYS = /** @type {const} */ ({
  key: 'board.key',
  section: 'board.section',
  source: 'board.source',
});

/** Snapshot key order. The writer emits exactly these; the reader demands exactly these. */
export const SNAPSHOT_KEYS = /** @type {const} */ ([
  'id',
  'status',
  'labels',
  'key',
  'what',
  'default',
  'cost',
  'condition',
  'section',
  'source',
]);

/**
 * @typedef {object} BoardRecord
 * @property {string} id
 * @property {string} status
 * @property {string[]} labels
 * @property {string | null} key
 * @property {string | null} what
 * @property {string | null} default
 * @property {string | null} cost
 * @property {string | null} condition
 * @property {string | null} section
 * @property {string | null} source
 */

/**
 * A cell value read out of `bd` metadata. A missing key is `null`; a key that
 * holds anything but a string is reported, never coerced — `bd update
 * --set-metadata board.what=123` stores the NUMBER 123, and a gate that
 * stringified it would be reading a cell nobody wrote.
 *
 * @param {Record<string, unknown>} meta
 * @param {string} key
 * @param {string} id
 * @param {string[]} problems
 * @returns {string | null}
 */
function stringCell(meta, key, id, problems) {
  if (!(key in meta)) return null;
  const v = meta[key];
  if (typeof v === 'string') return v;
  problems.push(
    `${id}: metadata ${key} is a ${v === null ? 'null' : typeof v}, not a string — write it with --metadata '{"${key}":"…"}'`,
  );
  return null;
}

/**
 * Project `bd export` output onto the board snapshot.
 *
 * `bd export` writes one JSON record per line, discriminated by `_type`
 * (`issue` | `memory`), every status included. A record with no `_type` but an
 * `id` is read as an issue, which is the pre-1.3 shape; anything else is skipped.
 *
 * `problems` are things the snapshot cannot represent honestly and that must
 * fail the sync rather than be dropped:
 *   - HALF A ROW: an open issue carrying a `board.*` metadata key but not the
 *     `board` label. Membership is the label, so that issue is invisible to the
 *     ratchet while looking, in `bd show`, exactly like a board row. Refused.
 *   - two issues claiming one migration `board.key`.
 *   - a cell that is not a string.
 *   - a line `bd` wrote that is not JSON.
 *
 * @param {string} text  raw `bd export` stdout
 * @returns {{ records: BoardRecord[], problems: string[] }}
 */
export function projectExport(text) {
  /** @type {BoardRecord[]} */
  const records = [];
  /** @type {string[]} */
  const problems = [];
  const keys = new Map();
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim();
    if (line === '') continue;
    /** @type {unknown} */
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      problems.push(`bd export line ${n + 1} is not JSON: ${line.slice(0, 80)}`);
      continue;
    }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const r = /** @type {Record<string, unknown>} */ (rec);
    if ('_type' in r ? r._type !== 'issue' : typeof r.id !== 'string') continue;
    if (typeof r.id !== 'string' || typeof r.status !== 'string') {
      problems.push(`bd export line ${n + 1}: an issue record without a string id/status`);
      continue;
    }
    if (r.status === 'closed') continue;
    const labels = Array.isArray(r.labels) ? r.labels.filter((l) => typeof l === 'string') : [];
    const meta =
      r.metadata !== null && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
        ? /** @type {Record<string, unknown>} */ (r.metadata)
        : {};
    const boardKeys = Object.keys(meta).filter((k) => k.startsWith('board.'));
    if (!labels.includes(BOARD_LABEL)) {
      if (boardKeys.length > 0) {
        problems.push(
          `${r.id}: carries ${boardKeys.join(', ')} but not the \`${BOARD_LABEL}\` label — HALF A ROW, invisible to the ratchet. ` +
            `Add the label (bd update ${r.id} --add-label ${BOARD_LABEL}) or remove the keys.`,
        );
      }
      continue;
    }
    const id = r.id;
    /** @type {BoardRecord} */
    const out = {
      id,
      status: r.status,
      labels: [...labels].sort(),
      key: stringCell(meta, PROVENANCE_KEYS.key, id, problems),
      what: stringCell(meta, CELL_KEYS.what, id, problems),
      default: stringCell(meta, CELL_KEYS.default, id, problems),
      cost: stringCell(meta, CELL_KEYS.cost, id, problems),
      condition: stringCell(meta, CELL_KEYS.condition, id, problems),
      section: stringCell(meta, PROVENANCE_KEYS.section, id, problems),
      source: stringCell(meta, PROVENANCE_KEYS.source, id, problems),
    };
    if (out.key !== null) {
      if (keys.has(out.key)) problems.push(`${id}: board.key ${out.key} is also on ${keys.get(out.key)}`);
      else keys.set(out.key, id);
    }
    records.push(out);
  }
  records.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { records, problems };
}

/**
 * The one writer. Deterministic: same records, same bytes.
 * @param {BoardRecord[]} records
 * @returns {string}
 */
export function serializeSnapshot(records) {
  return records.map((r) => `${JSON.stringify(Object.fromEntries(SNAPSHOT_KEYS.map((k) => [k, r[k]])))}\n`).join('');
}

/**
 * @param {unknown} v
 * @returns {string | null}
 */
const cellOrNull = (v) => (typeof v === 'string' ? v : null);

/**
 * The one reader, and it fails CLOSED: every deviation from what
 * `serializeSnapshot` writes is an error, and a caller that gets errors must not
 * report on the records.
 *
 * @param {string} text
 * @returns {{ records: BoardRecord[], errors: string[] }}
 */
export function parseSnapshot(text) {
  /** @type {BoardRecord[]} */
  const records = [];
  /** @type {string[]} */
  const errors = [];
  if (text !== '' && !text.endsWith('\n')) errors.push(`${BOARD_SNAPSHOT}: does not end in a newline`);
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let prev = null;
  for (let n = 0; n < lines.length; n++) {
    const at = `${BOARD_SNAPSHOT}:${n + 1}`;
    /** @type {unknown} */
    let rec;
    try {
      rec = JSON.parse(lines[n]);
    } catch {
      errors.push(`${at}: not JSON`);
      continue;
    }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) {
      errors.push(`${at}: not an object`);
      continue;
    }
    const r = /** @type {Record<string, unknown>} */ (rec);
    const got = Object.keys(r);
    if (got.join(',') !== SNAPSHOT_KEYS.join(',')) {
      errors.push(`${at}: keys are [${got.join(', ')}], the writer emits [${SNAPSHOT_KEYS.join(', ')}]`);
      continue;
    }
    if (typeof r.id !== 'string' || r.id === '') errors.push(`${at}: id is not a non-empty string`);
    if (typeof r.status !== 'string' || r.status === 'closed') errors.push(`${at}: status must be an open status`);
    if (!Array.isArray(r.labels) || !r.labels.every((l) => typeof l === 'string') || !r.labels.includes(BOARD_LABEL)) {
      errors.push(`${at}: labels must be strings and include \`${BOARD_LABEL}\``);
    }
    for (const k of ['key', 'what', 'default', 'cost', 'condition', 'section', 'source']) {
      if (r[k] !== null && typeof r[k] !== 'string') errors.push(`${at}: ${k} must be a string or null`);
    }
    if (typeof r.id === 'string') {
      if (prev !== null && !(prev < r.id))
        errors.push(`${at}: id ${r.id} is not after ${prev} — the writer sorts and never repeats`);
      prev = r.id;
    }
    const line = `${JSON.stringify(r)}`;
    if (line !== lines[n]) errors.push(`${at}: not in the writer's canonical form (board-sync --write writes it)`);
    records.push({
      id: typeof r.id === 'string' ? r.id : '',
      status: typeof r.status === 'string' ? r.status : '',
      labels: Array.isArray(r.labels) ? r.labels.filter((l) => typeof l === 'string') : [],
      key: cellOrNull(r.key),
      what: cellOrNull(r.what),
      default: cellOrNull(r.default),
      cost: cellOrNull(r.cost),
      condition: cellOrNull(r.condition),
      section: cellOrNull(r.section),
      source: cellOrNull(r.source),
    });
  }
  return { records, errors };
}

/**
 * One row's text as a review gate searches it for a `-> board:` phrase: the
 * four cells, newline-separated so a phrase can never straddle two cells.
 *
 * @param {BoardRecord} r
 * @returns {string}
 */
export function rowText(r) {
  return [r.what, r.default, r.cost, r.condition].map((c) => c ?? '').join('\n');
}
