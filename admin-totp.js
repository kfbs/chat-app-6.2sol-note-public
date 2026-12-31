import { Secret, TOTP } from 'otpauth';

const period = 30;
const digits = 6;
const secretSize = 20;

export function generateAdminTotpSecret() {
  return new Secret({ size: secretSize }).base32;
}

// Persist a successful step atomically with session issuance before accepting a login.
export function matchAdminTotpStep(secret, token, { timestamp = Date.now(), lastStep = -1 } = {}) {
  if (typeof secret !== 'string' || secret.length !== 32 || !/^[A-Z2-7]+$/u.test(secret)
    || typeof token !== 'string' || token.length !== digits || !/^\d+$/u.test(token)
    || !Number.isSafeInteger(timestamp) || timestamp < 0
    || !Number.isSafeInteger(lastStep) || lastStep < -1) return null;

  const delta = TOTP.validate({ secret, token, timestamp, digits, period, algorithm: 'SHA1', window: 1 });
  if (delta === null) return null;
  const step = TOTP.counter({ timestamp, period }) + delta;
  return step > lastStep ? step : null;
}
