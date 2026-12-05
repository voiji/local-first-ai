import { describe, expect, it } from 'bun:test';
import { sambanovaAdapter } from '../src/adapters/sambanova';

describe('SambaNova adapter', () => {
  // The ladder holds no row for this host: nobody verified a model id of it
  // (`docs/LADDER.md`). The adapter stays, so a row can come back by a catalog
  // edit alone. `tests/ladder.test.ts` pins what a router does with it.
  it('catalog: holds no row', () => {
    expect(sambanovaAdapter.id).toBe('sambanova');
    expect(sambanovaAdapter.kind).toBe('cloud');
    expect(sambanovaAdapter.catalog).toEqual([]);
  });
});
