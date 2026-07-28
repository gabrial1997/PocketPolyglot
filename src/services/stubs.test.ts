// Runtime-honesty guard (regression 6fb9e6a): object spread copies only OWN enumerable
// properties. If StubProgressService's methods were ever moved back to prototype-method
// syntax, `{ ...new StubProgressService(), getCoverage: fn }` would type-check fine (the
// type-checker reasons about the ProgressService interface shape, not runtime placement) but
// would silently drop getBandWords at runtime — exactly the bug several test fixtures hit.
import { StubProgressService } from './stubs';

describe('StubProgressService', () => {
  it('exposes its methods as own instance properties, so spreading an instance carries them at runtime', () => {
    const spread = {
      ...new StubProgressService(),
      getCoverage: async () => ({ total: 0, knownRanks: [] as number[] }),
    };
    expect(Object.keys(spread)).toEqual(
      expect.arrayContaining(['getBandWords', 'getCoverage', 'getPhraseProgress']),
    );
    expect(typeof spread.getBandWords).toBe('function');
  });
});
