import { describe, expect, it } from 'bun:test';
import { githubAdapter } from '../src/adapters/github';

describe('GitHub Models adapter', () => {
  // The ladder holds no row for this host: nobody verified a model id of it
  // (`docs/LADDER.md`). The adapter stays, so a row can come back by a catalog
  // edit alone. `tests/ladder.test.ts` pins what a router does with it.
  it('catalog: holds no row', () => {
    expect(githubAdapter.id).toBe('github');
    expect(githubAdapter.kind).toBe('cloud');
    expect(githubAdapter.catalog).toEqual([]);
  });
});
