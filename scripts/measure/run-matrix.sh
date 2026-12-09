#!/usr/bin/env bash
# Runs the lines of a run list (scripts/measure/runs.txt) one by one, each in a new
# Chrome and under its own e2e lease. A throwaway, like scripts/measure/peak.ts.
#
#   . ./.lane-env
#   MEASURE_DIR=<dir> bash scripts/measure/run-matrix.sh scripts/measure/runs.txt
#   node scripts/measure/analyze.ts <dir>/out
#
# <dir> holds the page bundle (dist/page.js, built here first), the browser profile that
# caches the weights (profile/) and one JSON file per run (out/). A run whose JSON file
# exists is skipped, so a list can be run again after a stop.
# A line: label mode model window sentences[,sentences...] [overflow-sentences]
# MEASURE_CATEGORIES=1 and MEASURE_DEDUP=1 pass through to the driver.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
: "${MEASURE_DIR:?set MEASURE_DIR}"
: "${E2E_PORT:?source ./.lane-env first}"
mkdir -p "$MEASURE_DIR/dist" "$MEASURE_DIR/profile" "$MEASURE_DIR/out"
bun build scripts/measure/page-entry.ts --target=browser --format=esm --outfile="$MEASURE_DIR/dist/page.js" >/dev/null
while read -r label mode model ctx sentences overflow; do
	case "$label" in '' | '#'*) continue ;; esac
	if [ -f "$MEASURE_DIR/out/$label.json" ]; then
		echo "skip $label"
		continue
	fi
	echo "=== $label $(date +%T)"
	# Other heavy processes, written down before the run.
	ps -A -o pid=,rss=,%cpu=,comm= | awk '$2 > 512000 || $3 > 50' | cut -c1-140
	E2E_LEASE_WATCHDOG_S=900 bash scripts/e2e-lease.sh with measure-peak -- env \
		MEASURE_DIST="$MEASURE_DIR/dist" MEASURE_PROFILE="$MEASURE_DIR/profile" MEASURE_OUT="$MEASURE_DIR/out" \
		MEASURE_CATEGORIES="${MEASURE_CATEGORIES:-0}" MEASURE_DEDUP="${MEASURE_DEDUP:-0}" \
		node scripts/measure/peak.ts "$label" "$mode" "$model" "$ctx" "$sentences" ${overflow:+"$overflow"}
	sleep 5
done <"$1"
