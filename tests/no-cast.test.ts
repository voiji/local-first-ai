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

/**
 * Each test starts a `bun` process, and the last one parses the whole source
 * tree. That is 0.1 to 0.2 s of CPU work on a quiet machine, and nothing here
 * waits on real time. Under a load average of 40 or more the default 5 s limit
 * is a measure of the machine, so the limit is wide.
 */
const SUBPROCESS_LIMIT_MS = 60_000;

describe('check-no-cast', () => {
  it(
    'exits 0 on a clean fixture',
    async () => {
      const r = await runScript(['tests/fixtures/no-cast/clean.ts.fixture']);
      expect(r.exitCode).toBe(0);
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'exits 1 on a fixture containing a cast, with file:line:col + summary in stderr',
    async () => {
      const r = await runScript(['tests/fixtures/no-cast/has-cast.ts.fixture']);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toMatch(/has-cast\.ts\.fixture:\d+:\d+/);
      expect(r.stderr).toContain('type assertion not allowed');
    },
    SUBPROCESS_LIMIT_MS,
  );

  it(
    'exits 0 on the real source tree (no casts outside dom-glue and branded)',
    async () => {
      const r = await runScript([]);
      expect(r.exitCode).toBe(0);
    },
    SUBPROCESS_LIMIT_MS,
  );
});
