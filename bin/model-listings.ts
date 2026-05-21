#!/usr/bin/env bun
/**
 * model-listings — CLI facade over scripts/provider-probes.ts. Hits any
 * configured provider's /models endpoint, normalizes per provider quirk,
 * emits a unified JSON shape.
 *
 *   probe [providers...] [--json] [--raw]    Fetch one or more providers.
 *   providers                                List known providers + auth env.
 *   diff <old.json> <new.json>               Compare two saved snapshots.
 *
 * Candidate 2 of EXTRACTION_PLAN. Wraps PROVIDER_PROBES (11 providers
 * with quirks already encoded) — same code refresh-catalogs uses.
 */
import { readFile } from 'node:fs/promises';
import * as v from 'valibot';
import { fetchProbeFacts, PROVIDER_PROBES, type ProviderProbe, type RemoteFacts } from '../scripts/provider-probes';

const RemoteFactsLooseSchema = v.object({
  contextWindow: v.optional(v.number()),
  tools: v.optional(v.boolean()),
  vision: v.optional(v.boolean()),
  costTier: v.optional(v.picklist(['free', 'low', 'medium', 'high'])),
});
type RemoteFactsLoose = v.InferOutput<typeof RemoteFactsLooseSchema>;
const ProviderSnapshotSchema = v.object({
  fetchedAt: v.string(),
  models: v.record(v.string(), RemoteFactsLooseSchema),
  skipReason: v.optional(v.string()),
  error: v.optional(v.string()),
});
const FullSnapshotSchema = v.record(v.string(), ProviderSnapshotSchema);

type Command = 'probe' | 'providers' | 'diff' | 'help';

interface ParsedArgs {
  readonly command: Command;
  readonly providers: readonly string[];
  readonly json?: boolean;
  readonly raw?: boolean;
  readonly files: readonly string[];
}

function isCommand(s: string | undefined): s is Command {
  return s === 'probe' || s === 'providers' || s === 'diff' || s === 'help';
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const first = argv[0];
  const command: Command = isCommand(first) ? first : 'help';
  const providers: string[] = [];
  const files: string[] = [];
  let json = false;
  let raw = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--raw') raw = true;
    else if (a !== undefined && !a.startsWith('--')) {
      if (command === 'diff') files.push(a);
      else providers.push(a);
    }
  }
  const out: { -readonly [K in keyof ParsedArgs]: ParsedArgs[K] } = {
    command,
    providers,
    files,
  };
  if (json) out.json = true;
  if (raw) out.raw = true;
  return out;
}

interface ProviderSnapshot {
  readonly fetchedAt: string;
  readonly models: Record<string, RemoteFacts>;
  readonly skipReason?: string;
  readonly error?: string;
  readonly raw?: unknown;
}

async function probeOne(probe: ProviderProbe, raw: boolean): Promise<ProviderSnapshot> {
  if (raw) {
    return probeRaw(probe);
  }
  const r = await fetchProbeFacts(probe);
  const fetchedAt = new Date().toISOString();
  if (!r.ok) {
    const out: ProviderSnapshot = {
      fetchedAt,
      models: {},
      ...(r.skipReason !== undefined && { skipReason: r.skipReason }),
      ...(r.error !== undefined && { error: r.error }),
    };
    return out;
  }
  const models: Record<string, RemoteFacts> = {};
  if (r.facts !== undefined) {
    for (const [id, facts] of r.facts) models[id] = facts;
  }
  return { fetchedAt, models };
}

async function probeRaw(probe: ProviderProbe): Promise<ProviderSnapshot> {
  const fetchedAt = new Date().toISOString();
  const headers: Record<string, string> = { Accept: 'application/json', ...probe.extraHeaders };
  if (probe.authEnv !== null) {
    const key = process.env[probe.authEnv];
    if (key === undefined || key.length === 0) {
      return { fetchedAt, models: {}, skipReason: `${probe.authEnv} not set` };
    }
    if (probe.authHeader === 'x-api-key' || probe.authHeader === 'x-goog-api-key') {
      headers[probe.authHeader] = key;
    } else {
      headers.Authorization = `Bearer ${key}`;
    }
  }
  try {
    const r = await fetch(probe.listingUrl, { headers });
    if (!r.ok) return { fetchedAt, models: {}, error: `HTTP ${r.status} ${r.statusText}` };
    const body: unknown = await r.json();
    return { fetchedAt, models: {}, raw: body };
  } catch (err) {
    return { fetchedAt, models: {}, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runProbe(args: ParsedArgs): Promise<void> {
  const selected =
    args.providers.length === 0 ? PROVIDER_PROBES : PROVIDER_PROBES.filter((p) => args.providers.includes(p.id));
  if (selected.length === 0) {
    process.stderr.write(`No matching providers. Try: ${PROVIDER_PROBES.map((p) => p.id).join(', ')}\n`);
    process.exit(1);
  }
  const snapshot: Record<string, ProviderSnapshot> = {};
  await Promise.all(
    selected.map(async (p) => {
      snapshot[p.id] = await probeOne(p, args.raw === true);
    }),
  );
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
    return;
  }
  for (const id of Object.keys(snapshot)) {
    const s = snapshot[id];
    if (s === undefined) continue;
    const count = Object.keys(s.models).length;
    if (s.skipReason !== undefined) process.stdout.write(`SKIP  ${id.padEnd(12)} ${s.skipReason}\n`);
    else if (s.error !== undefined) process.stdout.write(`ERROR ${id.padEnd(12)} ${s.error}\n`);
    else process.stdout.write(`OK    ${id.padEnd(12)} ${count} model${count === 1 ? '' : 's'}\n`);
  }
}

function runProviders(args: ParsedArgs): void {
  if (args.json === true) {
    const out = PROVIDER_PROBES.map((p) => ({
      id: p.id,
      listingUrl: p.listingUrl,
      authEnv: p.authEnv,
      authHeader: p.authHeader ?? 'Authorization',
    }));
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return;
  }
  process.stdout.write('Known providers:\n\n');
  for (const p of PROVIDER_PROBES) {
    const auth = p.authEnv === null ? 'public' : `env ${p.authEnv}`;
    process.stdout.write(`  ${p.id.padEnd(12)} ${auth.padEnd(28)} ${p.listingUrl}\n`);
  }
}

interface DiffRow {
  provider: string;
  added: readonly string[];
  removed: readonly string[];
  changed: readonly { id: string; old: RemoteFactsLoose; current: RemoteFactsLoose }[];
}

async function runDiff(args: ParsedArgs): Promise<void> {
  if (args.files.length !== 2) {
    process.stderr.write('diff requires exactly 2 files: <old.json> <new.json>\n');
    process.exit(1);
  }
  const [oldPath, newPath] = args.files;
  if (oldPath === undefined || newPath === undefined) return;
  const oldSnap = v.parse(FullSnapshotSchema, JSON.parse(await readFile(oldPath, 'utf8')));
  const newSnap = v.parse(FullSnapshotSchema, JSON.parse(await readFile(newPath, 'utf8')));
  const providers = new Set([...Object.keys(oldSnap), ...Object.keys(newSnap)]);
  const rows: DiffRow[] = [];
  for (const provider of providers) {
    const oldModels = oldSnap[provider]?.models ?? {};
    const newModels = newSnap[provider]?.models ?? {};
    const oldIds = new Set(Object.keys(oldModels));
    const newIds = new Set(Object.keys(newModels));
    const added = [...newIds].filter((id) => !oldIds.has(id));
    const removed = [...oldIds].filter((id) => !newIds.has(id));
    const changed: { id: string; old: RemoteFactsLoose; current: RemoteFactsLoose }[] = [];
    for (const id of oldIds) {
      if (!newIds.has(id)) continue;
      const oldFacts = oldModels[id];
      const newFacts = newModels[id];
      if (oldFacts === undefined || newFacts === undefined) continue;
      if (JSON.stringify(oldFacts) !== JSON.stringify(newFacts)) {
        changed.push({ id, old: oldFacts, current: newFacts });
      }
    }
    if (added.length + removed.length + changed.length > 0) {
      rows.push({ provider, added, removed, changed });
    }
  }
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }
  if (rows.length === 0) {
    process.stdout.write('No differences.\n');
    return;
  }
  for (const r of rows) {
    process.stdout.write(`${r.provider}:\n`);
    for (const id of r.added) process.stdout.write(`  + ${id}\n`);
    for (const id of r.removed) process.stdout.write(`  - ${id}\n`);
    for (const c of r.changed) {
      process.stdout.write(`  ~ ${c.id}\n`);
      process.stdout.write(`      old: ${JSON.stringify(c.old)}\n`);
      process.stdout.write(`      new: ${JSON.stringify(c.current)}\n`);
    }
  }
}

function printHelp(): void {
  process.stdout.write(`model-listings — normalized LLM provider /models snapshots

Usage:
  bun bin/model-listings.ts probe [providers...] [--json] [--raw]
  bun bin/model-listings.ts providers [--json]
  bun bin/model-listings.ts diff <old.json> <new.json> [--json]

Commands:
  probe       Fetch /models from each configured provider. No providers
              arg = all known. --json emits the unified snapshot shape.
              --raw skips normalization (returns provider response).
  providers   List known providers + their auth requirements.
  diff        Compare two saved probe outputs. Reports added/removed/
              changed models per provider.

Examples:
  bun bin/model-listings.ts probe                 # all providers, text out
  bun bin/model-listings.ts probe openai --json   # one provider, JSON
  bun bin/model-listings.ts probe --json > today.json
  bun bin/model-listings.ts diff yesterday.json today.json
`);
}

const args = parseArgs(process.argv.slice(2));
switch (args.command) {
  case 'probe':
    await runProbe(args);
    break;
  case 'providers':
    runProviders(args);
    break;
  case 'diff':
    await runDiff(args);
    break;
  default:
    printHelp();
}
