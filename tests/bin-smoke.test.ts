import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');

async function runCli(rel: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(['bun', 'run', resolve(REPO_ROOT, rel), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

describe('bin/browser-ml-probe', () => {
  it('prints help with no args', async () => {
    const r = await runCli('bin/browser-ml-probe.ts', []);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('browser-ml-probe');
    expect(r.stdout).toContain('classify');
  });

  it('classify with no UA prints the sample matrix', async () => {
    const r = await runCli('bin/browser-ml-probe.ts', ['classify']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Safari macOS');
    expect(r.stdout).toContain('tabBudgetMB=1500');
    expect(r.stdout).toContain('tabBudgetMB=500');
  });

  it('classify --json emits valid JSON', async () => {
    const r = await runCli('bin/browser-ml-probe.ts', ['classify', '--json']);
    expect(r.code).toBe(0);
    const parsed: unknown = JSON.parse(r.stdout);
    expect(Array.isArray(parsed)).toBe(true);
  });
});

describe('bin/model-listings', () => {
  it('prints help with no args', async () => {
    const r = await runCli('bin/model-listings.ts', []);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('model-listings');
  });

  it('providers lists 11 known providers', async () => {
    const r = await runCli('bin/model-listings.ts', ['providers', '--json']);
    expect(r.code).toBe(0);
    const parsed: unknown = JSON.parse(r.stdout);
    expect(Array.isArray(parsed)).toBe(true);
    if (Array.isArray(parsed)) {
      expect(parsed.length).toBe(11);
    }
  });

  it('probe rejects an unknown provider', async () => {
    const r = await runCli('bin/model-listings.ts', ['probe', 'definitely-not-a-provider']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('No matching providers');
  });
});

describe('bin/llm-bench', () => {
  it('prints help with no args', async () => {
    const r = await runCli('bin/llm-bench.ts', []);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('llm-bench');
  });

  it('inspect reports missing entries', async () => {
    const r = await runCli('bin/llm-bench.ts', ['inspect', 'definitely-not-a-model-zzz']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('No entry for');
  });

  it('inspect prints fields for a known entry', async () => {
    const r = await runCli('bin/llm-bench.ts', ['inspect', 'gpt-oss-120b']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('quality');
    expect(r.stdout).toContain('aaIntelligence');
  });
});
