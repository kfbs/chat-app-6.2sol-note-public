import assert from 'node:assert/strict';
import test from 'node:test';
import { generateAdminTotpSecret, matchAdminTotpStep } from '../admin-totp.js';

// RFC 6238 Appendix B's public SHA-1 test key, encoded in Base32.
const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('admin TOTP matches the published vectors and preserves leading zeroes', () => {
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 59_000 }), 1);
  assert.equal(matchAdminTotpStep(rfcSecret, '081804', { timestamp: 1_111_111_109_000 }), 37_037_036);
  assert.equal(matchAdminTotpStep(rfcSecret, '050471', { timestamp: 1_111_111_111_000 }), 37_037_037);
});

test('admin TOTP allows one adjacent step and rejects used or expired steps', () => {
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 29_000 }), 1);
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 89_000 }), 1);
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 90_000 }), null);
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 59_000, lastStep: 1 }), null);
  assert.equal(matchAdminTotpStep(rfcSecret, '287082', { timestamp: 89_000, lastStep: 2 }), null);
});

test('admin TOTP rejects malformed codes and missing or invalid enrollment keys', () => {
  for (const token of [undefined, 287082, ' 287082', '287082\n', '28708x', '94287082', '287083']) {
    assert.equal(matchAdminTotpStep(rfcSecret, token, { timestamp: 59_000 }), null);
  }
  for (const secret of [undefined, '', rfcSecret.slice(1), `${rfcSecret.slice(1)}0`]) {
    assert.equal(matchAdminTotpStep(secret, '287082', { timestamp: 59_000 }), null);
  }
});

test('admin TOTP generates separate 20-byte Base32 enrollment keys', () => {
  const first = generateAdminTotpSecret();
  const second = generateAdminTotpSecret();
  assert.match(first, /^[A-Z2-7]{32}$/u);
  assert.match(second, /^[A-Z2-7]{32}$/u);
  assert.notEqual(first, second);
});
