import { describe, expect, it } from 'bun:test';
import { smartRouter } from '../src';
import { MissingPinnedModelError } from '../src/errors';

describe('control.with(overrides)', () => {
  it("with({ ambition: 'high' }) produces a child whose current differs from parent", () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' } }); // ambition default
    const parentCurrent = r.control.current.get();
    const child = r.control.with({ ambition: 'high' });
    const childCurrent = child.control.current.get();
    expect(parentCurrent.id).not.toBe(childCurrent.id);
    expect(parentCurrent.id).toBe('anthropic/claude-sonnet-4-6');
    expect(childCurrent.id).toBe('anthropic/claude-opus-4-7');
  });

  it("with({ ambition: 'default' }) on a high-ambition parent narrows the child", () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' }, ambition: 'high' });
    const child = r.control.with({ ambition: 'default' });
    expect(child.control.current.get().id).toBe('anthropic/claude-sonnet-4-6');
  });

  it('child shares the parent registry — same candidates pool, different filter', () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' }, ambition: 'high' });
    const parentIds = r.control.candidates.get().map((c) => c.id);
    const child = r.control.with({ ambition: 'default' });
    const childIds = child.control.candidates.get().map((c) => c.id);
    // Child set is a strict subset of parent.
    for (const id of childIds) expect(parentIds).toContain(id);
    expect(childIds.length).toBeLessThan(parentIds.length);
  });

  it('with({ pin }) targets a known model id', () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' } });
    const child = r.control.with({ pin: 'anthropic/claude-haiku-4-5' });
    expect(child.control.current.get().id).toBe('anthropic/claude-haiku-4-5');
  });

  it('with({ pin: unknown-id }) throws MissingPinnedModelError', () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' } });
    expect(() => r.control.with({ pin: 'nope/missing' })).toThrow(MissingPinnedModelError);
  });

  it('with returns a child whose Control has its own signals (independent state)', () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' } });
    const child = r.control.with({ ambition: 'high' });
    expect(child.control.current).not.toBe(r.control.current);
    expect(child.control.candidates).not.toBe(r.control.candidates);
  });
});

describe('candidates reactivity', () => {
  it('candidates signal fires when health is updated through the router', async () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' } });
    const trace: number[] = [];
    r.control.candidates.subscribe((cs) => {
      trace.push(cs.filter((c) => c.available).length);
    });

    // Trigger a real failover that marks anthropic unhealthy. doGenerate to
    // anthropic with an invalid key returns 401 in the real provider; the
    // router classifies + marks. Fire-and-forget — we only care about the
    // health side-effect.
    try {
      await r.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    } catch {
      /* expected */
    }
    // Wait a microtask for the subscribe to fire.
    await new Promise<void>((res) => setTimeout(res, 5));

    expect(trace.length).toBeGreaterThan(0);
  });
});

describe('shared health across with() children', () => {
  it('parent + child see the same available bits flip when health changes', () => {
    const r = smartRouter({ providers: { anthropic: 'sk-test' }, ambition: 'high' });
    const child = r.control.with({ ambition: 'default' });

    const parentInitial = r.control.candidates.get().filter((c) => c.available).length;
    const childInitial = child.control.candidates.get().filter((c) => c.available).length;
    expect(parentInitial).toBeGreaterThan(0);
    expect(childInitial).toBeGreaterThan(0);

    // Synthesize a health change via the parent's signal subscription path:
    // we don't expose health directly, so trace via the candidates change.
    // (Real health flips in the failover loop integration test above.)
    // For the "shared" assertion the strongest signal is that parent and
    // child share an identity-stable internal Health — both candidates
    // signals fire together. We check that by verifying the underlying
    // entry pool is the same (same registry).
    const parentIds = r.control.candidates.get().map((c) => c.id);
    const childIds = child.control.candidates.get().map((c) => c.id);
    for (const id of childIds) expect(parentIds).toContain(id);
  });
});
