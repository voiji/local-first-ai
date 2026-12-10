#!/usr/bin/env bash
# Clean-install smoke. Packs a tarball and installs it in a clean temp
# project with `ai` and NOTHING else: no cloud provider package and no
# local engine package is named. It type-checks an import of the public
# surface, it BUNDLES the three core entry points for the browser with bun
# and with esbuild, and then it RUNS them with node.
#
# Catches these classes of regression:
#   - dist/ files missing from `package.json#files`
#   - public surface importing from internal paths the consumer can't reach
#   - a package that dist/ imports at the top level and `dependencies`
#     does not install (a type-check cannot see this: only a run can)
#   - a local engine whose absent package is not reported by name
#   - published types that import a type of an optional engine package
#   - a core entry whose closure imports an engine package: a bundler
#     resolves every import it reaches, a dynamic `import()` included, so
#     the browser build of an application without the engines fails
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
TMP="$(mktemp -d -t local-first-ai-clean-install)"
trap 'rm -rf "$TMP" "$REPO_ROOT/$TARBALL"' EXIT

cd "$TMP"
cat > package.json <<'EOF'
{
  "name": "local-first-ai-clean-install-smoke",
  "private": true,
  "type": "module"
}
EOF

# Install the local-first-ai tarball and `ai`, its one required peer. The cloud
# provider packages come with local-first-ai as its own dependencies. The local
# engine packages are optional peers, and this install has none of them.
echo "[clean-install] installing local-first-ai + ai..."
# esbuild is pinned, so that a new esbuild does not change the oracle.
npm install --silent "file:$REPO_ROOT/$TARBALL" \
  ai@^7 \
  typescript@^5 \
  esbuild@0.28.2

# The bundles below prove something only if no engine package is installed.
# An installer can add an optional peer, so this is checked, not assumed.
ENGINE_PACKAGES=(@browser-ai/core @browser-ai/transformers-js @browser-ai/web-llm @huggingface/transformers @mlc-ai/web-llm)
for name in "${ENGINE_PACKAGES[@]}"; do
  if [ -e "node_modules/$name" ]; then
    echo "[clean-install] FAILED: $name is installed, so a bundle proves nothing about its absence" >&2
    exit 1
  fi
done

# The browser bundles. An application imports a core entry and passes no
# engine, so each core entry must bundle with no engine package installed.
cat > app.js <<'EOF'
import { createRouter } from 'local-first-ai';
const { model } = createRouter({ providers: { anthropic: 'sk-test' } });
console.log(model.specificationVersion);
EOF
cat > app-registry.js <<'EOF'
import { buildRegistry } from 'local-first-ai/registry';
console.log(buildRegistry(['anthropic']).byId.size);
EOF
cat > app-svelte.js <<'EOF'
import { svelteStore } from 'local-first-ai/svelte';
console.log(typeof svelteStore);
EOF
for app in app.js app-registry.js app-svelte.js; do
  echo "[clean-install] bun build --target=browser $app"
  bun build "$app" --target=browser --outdir="out-bun-${app%.js}" >/dev/null
  echo "[clean-install] esbuild --bundle --platform=browser $app"
  npx --no-install esbuild "$app" --bundle --platform=browser --format=esm --log-level=warning --outdir="out-esbuild-${app%.js}"
done

# The negative arm: the same bundler fails on an engine entry whose package
# is absent. Without it, a bundler that stopped resolving imports would pass
# the three builds above with nothing checked.
cat > app-webllm.js <<'EOF'
import { webllm } from 'local-first-ai/webllm';
console.log(webllm.id);
EOF
echo "[clean-install] bun build of local-first-ai/webllm must fail with no WebLLM package..."
if NEGATIVE="$(bun build app-webllm.js --target=browser --outdir=out-bun-app-webllm 2>&1)"; then
  echo "[clean-install] FAILED: local-first-ai/webllm bundled with no WebLLM package installed" >&2
  exit 1
fi
if ! grep -q 'Could not resolve: "@browser-ai/web-llm"' <<<"$NEGATIVE"; then
  echo "[clean-install] FAILED: the bundle of local-first-ai/webllm failed for another reason:" >&2
  echo "$NEGATIVE" >&2
  exit 1
fi
echo '[clean-install] the bundle of local-first-ai/webllm fails as it must: Could not resolve "@browser-ai/web-llm"'

# Smoke import — exercises every public export the README + examples use.
cat > smoke.ts <<'EOF'
import {
  type AvailabilitySnapshot,
  createBrowserCrossTab,
  type Control,
  type ControlCandidate,
  type ControlCurrent,
  type CrossTab,
  modelIdOrThrow,
  NO_AVAILABILITY,
  NO_CROSS_TAB,
  NO_DEVICE,
  probeDevice,
  createRouter,
  type UpgradeEvent,
} from 'local-first-ai';
import { webllm } from 'local-first-ai/webllm';
import { transformersJs } from 'local-first-ai/transformers-js';
import { promptApi } from 'local-first-ai/prompt-api';

void NO_DEVICE;
void NO_AVAILABILITY;
void NO_CROSS_TAB;

const r = createRouter({ providers: { anthropic: 'sk-test' } });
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
void webllm;
void transformersJs;
void promptApi;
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

# The published types must not import a type of an engine package. This
# install has none of them, and `skipLibCheck` hides the import: the type
# reads as `any` and tsc says nothing. `skipLibCheck: false` was tried and is
# not used: it fails on a clean tree, on types of `@ai-sdk/provider` that
# need `@types/json-schema`. So the import specifiers are read. Lines of a
# comment are left out, because the documentation names the packages.
echo "[clean-install] reading the published types for engine imports..."
ENGINE_IMPORT="(from|import\\()[[:space:]]*['\"](@browser-ai/(core|transformers-js|web-llm)|@huggingface/transformers|@mlc-ai/web-llm)['\"/]"
LEAKS="$(grep -rnE --include='*.d.ts' "$ENGINE_IMPORT" node_modules/local-first-ai/dist | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(\*|/\*|//)' || true)"
if [ -n "$LEAKS" ]; then
  echo "[clean-install] FAILED: the published types import an optional engine package:" >&2
  echo "$LEAKS" >&2
  exit 1
fi
DTS_COUNT="$(find node_modules/local-first-ai/dist -name '*.d.ts' | wc -l | tr -d ' ')"
if [ "$DTS_COUNT" -eq 0 ]; then
  echo "[clean-install] FAILED: no .d.ts file in the installed dist, so nothing was read" >&2
  exit 1
fi
echo "[clean-install] $DTS_COUNT .d.ts files, no engine import"

# The run. `smoke.mjs` is what a consumer's first line does.
cat > smoke.mjs <<'EOF'
import assert from 'node:assert/strict';

// 1. This install has none of the local engine packages.
const ENGINE_PACKAGES = [
  '@browser-ai/core',
  '@browser-ai/transformers-js',
  '@browser-ai/web-llm',
  '@huggingface/transformers',
  '@mlc-ai/web-llm',
];
for (const name of ENGINE_PACKAGES) {
  await assert.rejects(import(name), `${name} is installed, so this run proves nothing about its absence`);
}

// 2. The three entry points import.
const lib = await import('local-first-ai');
const registry = await import('local-first-ai/registry');
const svelte = await import('local-first-ai/svelte');
assert.equal(typeof registry.buildRegistry, 'function');
assert.equal(typeof svelte.svelteStore, 'function');

// 3. A router with one cloud provider builds and has that provider's models.
const cloud = lib.createRouter({ providers: { anthropic: 'sk-test' } });
assert.equal(cloud.model.specificationVersion, 'v4');
assert.equal(cloud.control.current.get().provider, 'anthropic');
assert.ok(cloud.control.candidates.get().length > 0, 'no candidate for the cloud provider');

// 4. A local engine that is needed says by name which package it lacks.
//    The router has the WebLLM engine only, and the snapshot says the
//    device can run WebLLM. Nothing here reaches a network. The error class
//    comes from `local-first-ai` and the throw from `local-first-ai/webllm`, so the
//    `instanceof` below also says the two entries share one module instance.
const { webllm } = await import('local-first-ai/webllm');
const availability = {
  device: { ...lib.NO_DEVICE, hasGPU: true, gpuMaxBuffer: 2 ** 40, memoryGB: 64 },
  cachedModels: new Set(lib.allWebllmSuffixes().map((suffix) => lib.modelIdOrThrow(`webllm/${suffix}`))),
  promptApi: false,
  transformersJs: false,
};
const local = lib.createRouter(
  { providers: { local: [webllm] }, minLocalQuality: 0 },
  { availability, prep: 'off' },
);
const call = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };
const failure = await local.model.doGenerate(call).then(
  () => assert.fail('a call on WebLLM answered with no WebLLM package installed'),
  (reason) => reason,
);
assert.ok(failure instanceof lib.RouterError, `expected RouterError, got ${failure}`);
const first = failure.attempts[0]?.error;
assert.ok(first instanceof lib.LocalEnginePackageError, `expected LocalEnginePackageError, got ${first}`);
assert.ok(first instanceof lib.LocalEngineUnusableError);
assert.equal(first.engine, 'webllm');
console.log(`[clean-install] named failure: ${first.message}`);
// What a developer reads in a console is the stack and the inspected error.
// Neither may lead with the message of the parent class.
const { inspect } = await import('node:util');
for (const shown of [String(first.stack), inspect(first)]) {
  assert.ok(shown.startsWith(`LocalEnginePackageError: ${first.message}`), `the console shows: ${shown.slice(0, 200)}`);
  assert.ok(!shown.includes('until the page reloads'), 'the console shows the message of the parent class');
}

// 5. The failure is for the page: the next call does not try WebLLM again.
const again = await local.model.doGenerate(call).then(
  () => assert.fail('the second call answered'),
  (reason) => reason,
);
assert.ok(again instanceof lib.RouterError, `expected RouterError on the second call, got ${again}`);
const namedAgain = again.attempts.filter((a) => a.error instanceof lib.LocalEnginePackageError);
assert.equal(namedAgain.length, 0, 'WebLLM was tried again after its package failed to import');

// 6. The old shape of `local` is refused by name at construction.
assert.throws(
  () => lib.createRouter({ providers: { anthropic: 'sk-test', local: true } }),
  (err) => err instanceof lib.InvalidProviderConfigError && err.message.includes("from 'local-first-ai/webllm'"),
);

// 7. An unhandled rejection ends node with a non-zero code, so reaching
//    this line after a turn of the event loop says there was none.
await new Promise((resolve) => setTimeout(resolve, 50));
console.log('[clean-install] run OK');
EOF

echo "[clean-install] running the import with no local engine package..."
node smoke.mjs

echo "[clean-install] OK"
