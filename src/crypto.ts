import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { ConfigurationError } from "./errors.js";

/** A random numeric code, leading zeros kept. `rng` returns an integer in `[0, max)`; it is injectable for tests. */
export function generateCode(length: number, rng: (maxExclusive: number) => number = randomInt): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    const n = rng(10);
    if (!Number.isInteger(n) || n < 0 || n > 9)
      throw new ConfigurationError("random must return an integer from 0 to 9");
    out += String(n);
  }
  return out;
}

export const generateSalt = (): string => randomBytes(16).toString("base64url");
/** A random UUID (version 4), so stores with a uuid column can use it as is. */
export const generateId = (): string => randomUUID();

/** Spaces, dashes, and invisible format marks people paste around or inside a code are ignored. */
export const normalizeCode = (raw: string): string =>
  raw.replace(/[\s\-\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\u2010-\u2015\u2212]/g, "");

const mac = (secret: string, ...parts: string[]): string => {
  const h = createHmac("sha256", secret);
  for (const p of parts) h.update(p).update("\0");
  return h.digest("base64url");
};

/**
 * Keyed hash of a code. The key is the optional server-side `secret` (keep it out of the database). The salt, the
 * challenge id and the scope bind the hash to one challenge, so a code copied from one row is useless in another.
 */
export const hashCode = (
  secret: string,
  challenge: { id: string; scope: string | null; salt: string },
  code: string,
): string => mac(secret, "code", challenge.salt, challenge.id, challenge.scope ?? "", code);

/** Keyed hash used for subjects and rate-limit keys, so stores never see phone numbers or addresses. */
export const keyedHash = (secret: string, domain: string, value: string): string => mac(secret, domain, value);

/** Constant-time string comparison. Different lengths compare unequal without leaking where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) {
    timingSafeEqual(x, x);
    return false;
  }
  return timingSafeEqual(x, y);
}
