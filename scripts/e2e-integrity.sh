#!/usr/bin/env bash
# Is every Playwright spec on disk still DISCOVERED by Playwright?
# Installed by `repo-gates`. ~1s, no browser — meant for the INNER loop.
#
# WHY THIS EXISTS. In the repo this came from, a vitest file placed in
# `tests/e2e/` was loaded by Playwright (its default testMatch takes any
# `.test.ts` under testDir), threw on vitest's `describe`, and killed discovery
# for the WHOLE suite — `playwright test --list` reported "0 tests in 0 files".
# Every targeted run kept passing, because naming a spec explicitly still works.
# The gate was dead and nothing said so.
#
# That is the failure mode that makes deferring a full sweep dangerous: a suite
# can stop existing without a single red tick. So this compares the SET of spec
# files on disk against the SET Playwright actually lists — not merely "is the
# total above zero", which would still pass if one spec quietly dropped out.
#
# Config: E2E_SPEC_GLOB (default tests/e2e/*.spec.ts), E2E_CONFIG (default
# playwright.config.ts), E2E_PORT (default 3999 — a port nothing serves, so
# listing never starts a server).
#
# THE SAME LESSON ONE LEVEL IN, which this check does not cover and cannot. A
# FILTERED run (`--grep`) whose pattern matches nothing prints "No tests found",
# and a reader scanning for "N passed" / "N failed" sees neither — silence reads
# as green. In the origin repo four planted-defect falsification runs used a
# `--grep` with '>' between titles; Playwright joins titles with U+203A, so every
# one matched zero tests and would have been recorded as done while proving
# nothing. The rule, for any filtered invocation: require the run to have
# REPORTED a count before reading anything into its output. A zero-test run is
# a broken harness, never a result.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

SPEC_GLOB="${E2E_SPEC_GLOB:-tests/e2e/*.spec.ts}"
CONFIG="${E2E_CONFIG:-playwright.config.ts}"

# testIgnore'd specs are legitimately absent from discovery. Read the list from
# the config rather than hardcoding it, or this check starts lying the moment
# that list changes.
# Newline-separated, not an array: macOS ships bash 3.2, which has no `mapfile`.
#
# ACCEPT EITHER SHAPE, AND NEVER YIELD EMPTY BY ACCIDENT. In the origin repo the
# pattern assumed a single quoted string; a commit turned the value into an
# ARRAY to add a second spec, the `[` sat between the colon and the quote, the
# pattern matched nothing, grep exited 1 — and under `set -euo pipefail` a
# failing command substitution in an assignment kills the script on the spot:
# exit 1, no output, every invocation, for ~8 hours. A change silently disabled
# the gate designed to catch silent disabling. So: an absent `testIgnore:` key
# is legitimate (nothing is excluded); a key that is present but unparseable is
# that bug again, and it exits BROKEN rather than quietly excluding nothing.
#
# COMMENTS ARE STRIPPED FIRST. A `testIgnore:` that appears only in a comment
# (`// testIgnore: ['x.spec.ts'] — old list`) is not a key, and would otherwise
# be read as one: an ignored name that is not ignored, or a false BROKEN when
# the comment's text does not parse. Line comments go before the newlines are
# flattened (a `//` only counts at line start or after whitespace, so a URL in a
# string survives), block comments after, by a small node scan that skips quoted
# strings: a glob such as '**/*.slow.spec.ts' holds `/*` and is not a comment.
IGNORED=""
CONFIG_BODY=""
if [ -f "$CONFIG" ]; then
	CONFIG_BODY="$(sed -E 's#(^|[[:space:]])//.*$##' "$CONFIG" | tr '\n' ' ' | node -e '
let s = require("fs").readFileSync(0, "utf8"), o = "", q = "";
for (let i = 0; i < s.length; i++) {
	const c = s[i];
	if (q) { o += c; if (c === "\\") o += s[++i] ?? ""; else if (c === q) q = ""; }
	else if (c === "\x27" || c === "\"") { q = c; o += c; }
	else if (c === "/" && s[i + 1] === "*") { const e = s.indexOf("*/", i + 2); if (e < 0) break; i = e + 1; }
	else o += c;
}
process.stdout.write(o);
')"
fi
if [ -n "$CONFIG_BODY" ] && printf '%s\n' "$CONFIG_BODY" | grep -q 'testIgnore:'; then
	# Newlines are already flattened (above), because `grep -oE` matches within a
	# single line and a formatter will wrap a growing array across several.
	# Either quote: a formatter's default may be double quotes.
	RAW_IGNORE="$(printf '%s\n' "$CONFIG_BODY" | grep -oE "testIgnore:[[:space:]]*(\[[^]]*\]|'[^']*'|\"[^\"]*\")" || true)"
	IGNORED="$(printf '%s\n' "$RAW_IGNORE" | grep -oE "'[^']+'|\"[^\"]+\"" | tr -d "'\"" | sed 's#^\*\*/##' || true)"
	if [ -z "$IGNORED" ]; then
		echo "e2e-integrity is BROKEN — $CONFIG has a \`testIgnore:\` key" >&2
		echo "but this script could not parse a single spec name out of it." >&2
		echo "Matched: '${RAW_IGNORE:-<nothing>}'" >&2
		echo >&2
		echo "Teach the pattern the new shape. Do NOT let it yield empty: that is the" >&2
		echo "failure described above, where the gate stopped reporting at all and" >&2
		echo "nothing said so." >&2
		exit 1
	fi
fi

on_disk() {
	for f in $SPEC_GLOB; do
		[ -e "$f" ] || continue
		base="$(basename "$f")"
		if [ -n "$IGNORED" ] && printf '%s\n' "$IGNORED" | grep -qxF "$base"; then continue; fi
		echo "$base"
	done | sort -u
}

# `|| true` on BOTH the run and the parse, deliberately. When discovery is
# broken Playwright exits non-zero, and under `set -euo pipefail` that killed
# this script silently — it reported nothing and exited 0 through a pipe, so the
# first version of this check passed on the exact bug it exists to catch. An
# instrument that dies quietly is worse than no instrument.
# `--config` only when the file exists: with none, Playwright finds its own
# default (a .js or .mjs config, say), and naming a missing file would red.
CONFIG_ARG=()
[ -f "$CONFIG" ] && CONFIG_ARG=(--config="$CONFIG")
RAW="$(E2E_PORT="${E2E_PORT:-3999}" npx playwright test ${CONFIG_ARG[@]+"${CONFIG_ARG[@]}"} --list 2>&1 || true)"
# ONLY LISTING LINES (`›`) COUNT AS SEEN. RAW carries stderr too, and a spec that
# throws at module level prints a stack trace, `at .../x.spec.ts:12:3`, which the
# path pattern matches: the broken spec would read as discovered while the
# listing omits it. RAW itself stays whole, for the diagnostics below.
seen="$(printf '%s\n' "$RAW" | grep '›' | grep -oE '[A-Za-z0-9_.-]+\.spec\.ts:' | sed 's/:$//' | sort -u || true)"
disk="$(on_disk)"

if [ -z "$disk" ]; then
	echo "e2e-integrity: no spec files match '$SPEC_GLOB' — nothing to check." >&2
	echo "  (set E2E_SPEC_GLOB if your specs live elsewhere.)" >&2
	exit 0
fi

if [ -z "$seen" ]; then
	echo "e2e discovery is BROKEN — Playwright listed NO specs at all." >&2
	echo "Last lines of its output:" >&2
	printf '%s\n' "$RAW" | tail -6 | sed 's/^/  /' >&2
	exit 1
fi

missing="$(comm -23 <(printf '%s\n' "$disk") <(printf '%s\n' "$seen") || true)"

if [ -n "$missing" ]; then
	echo "e2e discovery is BROKEN — these spec files exist but Playwright does not list them:" >&2
	echo "$missing" | sed 's/^/  /' >&2
	echo >&2
	echo "Most likely a non-Playwright test (or a module-level throw) inside the spec" >&2
	echo "directory is crashing discovery. Run: npx playwright test --list" >&2
	exit 1
fi

# THE SIBLING BLIND SPOT. Everything above SUBTRACTS $IGNORED from the on-disk
# set before comparing against the main config's listing — so a spec named in
# `testIgnore` is correctly never expected to show up there. But subtracting is
# not verifying: it never checks that the config those specs are supposed to be
# reachable through still lists them. Break that config's `testMatch` and BOTH
# configs stop discovering them, while this script still prints "OK".
#
# EVERY SIBLING CONFIG, FOUND BY GLOB, not a named one: a hardcoded name would
# report a new sibling's spec as discovered by NEITHER config — a true-looking
# red for a false reason — and would go on ignoring any third one. The union of
# what all siblings list is the set that matters.
#
# ONLY WHEN A SIBLING EXISTS. With no `playwright.*.config.ts` beside the main
# one, nothing claims to own the ignored specs, and they are simply ignored.
SIBLINGS=""
for cfg in playwright.*.config.ts; do
	[ -f "$cfg" ] && [ "$cfg" != "$CONFIG" ] && SIBLINGS="$SIBLINGS $cfg"
done
if [ -n "$IGNORED" ] && [ -n "$SIBLINGS" ]; then
	SIBLING_SEEN=""
	for cfg in $SIBLINGS; do
		# STDERR IS DISCARDED, and only lines with the listing shape (`›`) are
		# read. With `2>&1` a config whose spec THROWS at module level still
		# "discovers" it: the stack trace prints `at .../x.spec.ts:12:3`, which the
		# path pattern matches happily. A run that crashes now yields an empty set
		# and reds as "discovered by no config", which is the truth.
		RAW_SIB="$(E2E_PORT="${E2E_PORT:-3999}" npx playwright test --config="$cfg" --list 2>/dev/null || true)"
		CFG_SEEN="$(printf '%s\n' "$RAW_SIB" | grep '›' | grep -oE '[A-Za-z0-9_.-]+\.spec\.ts:' | sed 's/:$//' | sort -u || true)"
		# AND A SIBLING MAY NOT REACH PAST WHAT THE MAIN SUITE IGNORES. The union
		# below only asks whether every ignored spec is listed SOMEWHERE; delete a
		# sibling's `testMatch` and it inherits Playwright's default, lists every
		# spec, and covers every ignored name forever — a real break in another
		# sibling would then read OK. Subset is the property that cannot be
		# satisfied by becoming broader.
		cfg_extra="$(comm -13 <(printf '%s\n' "$IGNORED" | sort -u) <(printf '%s\n' "$CFG_SEEN" | grep -v '^$') || true)"
		if [ -n "$cfg_extra" ]; then
			echo "e2e discovery is BROKEN — $cfg lists specs that $CONFIG does NOT" >&2
			echo "testIgnore, so they would run in BOTH the main sweep and this config:" >&2
			echo "$cfg_extra" | sed 's/^/  /' >&2
			echo >&2
			echo "A sibling config exists to own specs the main suite skips. Check its testMatch." >&2
			exit 1
		fi
		SIBLING_SEEN="$SIBLING_SEEN
$CFG_SEEN"
	done
	SIBLING_SEEN="$(printf '%s\n' "$SIBLING_SEEN" | grep -v '^$' | sort -u || true)"
	sibling_missing="$(comm -23 <(printf '%s\n' "$IGNORED" | sort -u) <(printf '%s\n' "$SIBLING_SEEN") || true)"
	if [ -n "$sibling_missing" ]; then
		echo "e2e discovery is BROKEN — these specs are testIgnore'd out of $CONFIG" >&2
		echo "and NO sibling playwright.*.config.ts lists them either, so they are" >&2
		echo "discovered by no config at all:" >&2
		echo "$sibling_missing" | sed 's/^/  /' >&2
		echo >&2
		echo "Check the testMatch of the config that is supposed to own them. Run, per config:" >&2
		echo "  npx playwright test --config=playwright.<name>.config.ts --list" >&2
		exit 1
	fi
fi

echo "e2e discovery OK: $(echo "$disk" | wc -l | tr -d ' ') spec files, all listed"
