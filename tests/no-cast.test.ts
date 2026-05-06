import { describe, expect, it } from 'bun:test';

const SCRIPT = 'scripts/check-no-cast.ts';

async function runScript(args: string[]): Promise<{ exitCode: number; stderr: string }> {
  const proc = Bun.spawn(['bun', 'run', SCRIPT, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const exitCode = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  return { exitCode, stderr };
}

describe('check-no-cast', () => {
  it('exits 0 on a clean fixture', async () => {
    const r = await runScript(['tests/fixtures/no-cast/clean.ts.fixture']);
    expect(r.exitCode).toBe(0);
  });

  it('exits 1 on a fixture containing a cast, with file:line:col + summary in stderr', async () => {
    const r = await runScript(['tests/fixtures/no-cast/has-cast.ts.fixture']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/has-cast\.ts\.fixture:\d+:\d+/);
    expect(r.stderr).toContain('type assertion not allowed');
  });

  it('exits 0 on the real source tree (no casts outside dom-glue and branded)', async () => {
    const r = await runScript([]);
    expect(r.exitCode).toBe(0);
  });
});
