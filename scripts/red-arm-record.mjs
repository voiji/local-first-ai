/**
 * The PURE half of the red-arm writer: turn two observed runs into a registry
 * record, or refuse.
 *
 * WHY THIS EXISTS. `check-red-arms.mjs` requires every registry entry to carry
 * `source.kind: "run"`, which it defines as written by a falsification run
 * rather than by hand. This is the writer: `scripts/record-red-arm.mjs` runs the
 * spec broken and whole and hands the two outcomes here.
 *
 * SPLIT OF AUTHORITY, which is the whole design. The RUN owns what was measured:
 * the two outputs, their exit codes, their extracted values. The HUMAN owns what
 * it means: the aiming guards, the covered sites, the threshold and its note.
 * Neither can forge the other's half. That is what makes `source.kind: "run"`
 * a true statement rather than a field someone typed — it asserts only the part
 * this tool actually observed.
 *
 * THIS MODULE TOUCHES NO FILES AND SPAWNS NO PROCESSES, so every refusal below is
 * testable without a browser. A gate with no inversion test is the defect
 * `check-red-arms` was built to stop; a writer without one would reproduce it.
 */

/** Same normalisation `check-red-arms.mjs` uses to compare a recorded assertion
 *  against the spec source: ALL whitespace, quote characters, commas and semicolons
 *  stripped, because a formatter reflows these files (re-indent, wrap, quote style,
 *  trailing comma) and none of that is a change of guard. */
/** @param {string} s */
export const norm = (s) => s.replace(/[\s'"`,;]+/g, '');

export class RedArmRefusal extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'RedArmRefusal';
  }
}

/** Pull a numeric value out of an arm's output, or null when the manifest names
 *  no pattern. Null is a legitimate answer — a pass/fail oracle has no value —
 *  and the record carries `value_note` to say so rather than inventing a 0. */
/**
 * @param {string} output
 * @param {string | undefined} pattern
 * @returns {number | null}
 */
export function extractValue(output, pattern) {
  if (!pattern) return null;
  const m = new RegExp(pattern).exec(output);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Build the registry record, or throw `RedArmRefusal`.
 *
 * EVERY REFUSAL HERE IS A WAY THE ARM COULD BE A LIE WHILE LOOKING FINE. They are
 * listed in the order a run fails them in practice:
 *
 *  1. The mutation did not break the spec. Both arms pass, so nothing was
 *     falsified and the "red arm" is a green run wearing a label. This is the
 *     single most important refusal: it is exactly what a writer that trusted its
 *     inputs would emit happily.
 *  2. The red arm failed for a DIFFERENT reason than the one claimed. The
 *     `expected_failure_text` is the aim; an arm that goes red on a timeout, a
 *     missing fixture or an unrelated assertion proves the spec can fail, not
 *     that it can see this defect.
 *  3. The green arm still carries the failure text — the restore did not restore.
 *  4. The two arms are byte-identical, i.e. one run recorded twice.
 *  5. Both arms extracted the SAME number, which is the numeric form of (4).
 *  6. The recorded assertion is not in the spec. The gate checks this too; doing
 *     it here means the writer never emits an entry that is stale on arrival.
 */
/**
 * @param {{ manifest: any, red: { exitCode: number, output: string },
 *          green: { exitCode: number, output: string }, specSource: string,
 *          environmentCause?: (output: string) => string | null }} args
 *  `environmentCause` is handed in, not imported: this module must load on its own
 *  (the installer's copy of `e2e-environment.mjs` is a template until installed).
 */
export function buildRecord({ manifest, red, green, specSource, environmentCause = () => null }) {
  const t = manifest.expected_failure_text;
  // A run the environment killed before any test ran says nothing about the restore
  // or the aim, so name that cause first: the two refusals below would blame them.
  for (const [arm, run] of [
    ['broken', red],
    ['restored', green],
  ]) {
    const cause = run.exitCode !== 0 && !run.output.includes(`Error: ${t}`) ? environmentCause(run.output) : null;
    if (cause) {
      throw new RedArmRefusal(
        `The ${arm} arm failed because of its environment, not the mutation: ${cause}.\n` +
          'Nothing was recorded. Fix that, then record again.',
      );
    }
  }

  if (red.exitCode === 0) {
    throw new RedArmRefusal(
      `The broken arm PASSED (exit 0). The mutation described as "${manifest.mutation.broke}" ` +
        'did not break the spec, so nothing was falsified. A red arm that is green is not an ' +
        'arm — re-aim the mutation, or the spec, before recording anything.',
    );
  }
  if (green.exitCode !== 0) {
    throw new RedArmRefusal(
      `The restored arm FAILED (exit ${green.exitCode}). Either the restore did not put the ` +
        'file back, or the spec fails for a reason unrelated to the mutation. Neither state ' +
        'can produce an honest record.',
    );
  }
  // ANCHORED ON `Error: `, NOT A BARE SUBSTRING MATCH. Playwright prints a ±5-line
  // code frame around the failing assertion, so the assertion's own MESSAGE TEXT
  // appears in the output twice: once as the failure, and once as quoted source.
  // A bare `includes` is therefore satisfied by a run that failed on a DIFFERENT
  // assertion whose frame happens to span these lines — an off-target red reading
  // as an aimed one, which is the one thing this check exists to tell apart.
  if (!red.output.includes(`Error: ${t}`)) {
    throw new RedArmRefusal(
      `The broken arm went red, but WITHOUT the failure this record claims:\n  ${t}\n` +
        'So the spec can fail — it has not been shown to fail for this reason. That is the ' +
        'difference between an instrument that responds and one that is aimed.\n' +
        '(Matched as `Error: <text>`; the bare text also appears inside Playwright’s code ' +
        'frame, where it proves nothing.)',
    );
  }
  if (green.output.includes(`Error: ${t}`)) {
    throw new RedArmRefusal(`The restored arm still carries the failure text:\n  ${t}\nThe restore did not restore.`);
  }
  // NO `red.output === green.output` CHECK HERE, deliberately, though the gate
  // has one. It is unreachable behind the two above: identical outputs either
  // both contain `expected_failure_text`, and the green check fires, or neither
  // does, and the red check fires. Writing it anyway would be an arm no test can
  // pull — the shape of a guard nothing can trip.
  // The gate keeps its copy because it validates hand-written entries too, where
  // nothing guarantees the other two ran.

  const redValue = extractValue(red.output, manifest.value_pattern);
  const greenValue = extractValue(green.output, manifest.value_pattern);
  if (typeof redValue === 'number' && redValue === greenValue) {
    throw new RedArmRefusal(`Both arms extracted the same value (${redValue}). One measurement recorded twice.`);
  }

  if (!norm(specSource).includes(norm(manifest.assertion))) {
    throw new RedArmRefusal(
      `The recorded assertion is not in ${manifest.spec}. An entry that is stale on arrival is ` +
        'worse than none: the gate would accept it today and mis-describe the guard tomorrow.',
    );
  }

  // `undefined` rather than a conditional spread: `JSON.stringify` drops an
  // undefined value, so the field is absent from the record exactly when it has
  // nothing to say, and the shape stays one readable object literal. The
  // spread form would put a key in the record that has nothing to say.
  return {
    id: manifest.id,
    spec: manifest.spec,
    assertion: manifest.assertion,
    mutation: manifest.mutation,
    expected_failure_text: t,
    red: { output: red.output, value: redValue },
    green: {
      output: green.output,
      value: greenValue,
      value_note:
        greenValue === null
          ? 'The green arm printed no value matching the manifest pattern, which is what a ' +
            'passing run of this spec does — the assertion only prints on failure. Recording a ' +
            '0 would be a precision this run does not have.'
          : undefined,
    },
    threshold: manifest.threshold ?? null,
    threshold_note: manifest.threshold_note ?? undefined,
    aiming_guards: manifest.aiming_guards,
    covers: manifest.covers,
    source: {
      kind: 'run',
      ref: manifest.source_ref,
      note:
        `Both arms were produced by \`scripts/record-red-arm.mjs\` on ${new Date()
          .toISOString()
          .slice(0, 10)}. The outputs below are what those two runs printed; the aiming ` +
        'guards, covered sites and threshold are the manifest’s, i.e. authored. The tool ' +
        'asserts only the half it observed.',
    },
  };
}
