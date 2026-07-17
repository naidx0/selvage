import { describe, expect, it } from 'vitest';
import { stableStringify } from '../core/sync.js';

describe('stableStringify', () => {
  it('is key-order independent', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });

  it('treats an undefined-valued key identically to a missing key', () => {
    // A jsonb column stores the key absent, so the diff must not see it as present
    // (else a connector emitting an undefined value would thrash the refresh).
    expect(stableStringify({ k: undefined })).toBe(stableStringify({}));
    expect(stableStringify({ a: 1, k: undefined })).toBe(stableStringify({ a: 1 }));
  });

  it('serializes undefined array elements as null, matching jsonb storage', () => {
    // flush() runs the value through JSON.stringify before it lands in jsonb, which
    // renders undefined array elements as null. stableStringify must do the same, or
    // an array with an undefined element would false-diff against its stored form.
    const withUndefined = { arr: ['a', undefined, 'b'] };
    const withNull = { arr: ['a', null, 'b'] };
    expect(stableStringify(withUndefined)).toBe(stableStringify(withNull));
    // Round-trips equal against what jsonb actually stores.
    const stored = JSON.parse(JSON.stringify(withUndefined));
    expect(stableStringify(withUndefined)).toBe(stableStringify(stored));
  });
});
