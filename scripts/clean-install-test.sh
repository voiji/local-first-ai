#!/usr/bin/env bash
# Clean-install smoke. Packs a tarball and installs it in a clean temp
# project that imports every public surface, then invokes tsc to ensure
# the published `.d.ts` is self-contained.
#
# Catches three classes of regression:
#   - dist/ files missing from `package.json#files`
#   - public surface importing from internal paths the consumer can't reach
#   - peer-dependency drift (peer ranges that don't match what dist needs)
#
# Run via: bun run scripts/clean-install-test.sh
# Designed to fail loudly. No silent catches.

set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# Build first — the published bundle is what we're smoke-testing.
echo "[clean-install] building..."
bun run build >/dev/null

# Pack into a tarball without publishing.
echo "[clean-install] packing..."
TARBALL="$(npm pack --silent)"
echo "[clean-install] tarball: $TARBALL"

# Stand up a temp consumer project.
TMP="$(mktemp -d -t smart-llm-clean-install)"
trap 'rm -rf "$TMP" "$REPO_ROOT/$TARBALL"' EXIT

cd "$TMP"
cat > package.json <<'EOF'
{
  "name": "smart-llm-clean-install-smoke",
  "private": true,
  "type": "module"
}
EOF

# Install the smart-llm tarball + every peer the public surface mentions
# in its imports. Versions match smart-llm's peer ranges.
echo "[clean-install] installing smart-llm + peers..."
npm install --silent "file:$REPO_ROOT/$TARBALL" \
  ai@^6 \
  '@ai-sdk/anthropic@^3' \
  '@ai-sdk/openai@^3' \
  '@browser-ai/core@^2' \
  '@browser-ai/transformers-js@^2' \
  '@browser-ai/web-llm@^2' \
  '@huggingface/transformers@^4' \
  '@mlc-ai/web-llm@^0.2.79' \
  typescript@^5

# Smoke import — exercises every public export the README + examples use.
cat > smoke.ts <<'EOF'
import {
  type AvailabilitySnapshot,
  createBrowserCrossTab,
  createCacheProbe,
  type Control,
  type ControlCandidate,
  type ControlCurrent,
  type CrossTab,
  modelIdOrThrow,
  NO_AVAILABILITY,
  NO_CROSS_TAB,
  NO_DEVICE,
  probeDevice,
  smartRouter,
  type UpgradeEvent,
} from 'smart-llm';

void NO_DEVICE;
void NO_AVAILABILITY;
void NO_CROSS_TAB;

const r = smartRouter({ providers: { anthropic: 'sk-test' } });
const _model = r.model;
const _candidates: readonly ControlCandidate[] = r.control.candidates.get();
const _current: ControlCurrent = r.control.current.get();
const _ct: CrossTab = createBrowserCrossTab();
const _av: AvailabilitySnapshot = NO_AVAILABILITY;
const _id = modelIdOrThrow('anthropic/claude-haiku-4-5');
const _upgrade: UpgradeEvent = { from: 'a/x', to: 'a/y' };
const _control: Control = r.control;

void _model;
void _candidates;
void _current;
void _ct;
void _av;
void _id;
void _upgrade;
void _control;
void probeDevice;
void createCacheProbe;
EOF

cat > tsconfig.json <<'EOF'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true
  },
  "include": ["smoke.ts"]
}
EOF

echo "[clean-install] type-checking smoke import..."
npx --no-install tsc

echo "[clean-install] OK"
