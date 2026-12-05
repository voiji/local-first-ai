import { describe, expect, it } from 'bun:test';
import { hyperbolicAdapter } from '../src/adapters/hyperbolic';

describe('Hyperbolic adapter', () => {
  // The ladder holds no row for this host: nobody verified a model id of it
  // (`docs/LADDER.md`). The adapter stays, so a row can come back by a catalog
  // edit alone. `tests/ladder.test.ts` pins what a router does with it.
  it('catalog: holds no row', () => {
    expect(hyperbolicAdapter.id).toBe('hyperbolic');
    expect(hyperbolicAdapter.kind).toBe('cloud');
    expect(hyperbolicAdapter.catalog).toEqual([]);
  });
});
