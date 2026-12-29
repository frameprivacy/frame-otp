import {
  createHmac,
  createSecretKey,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
  type KeyObject,
} from "node:crypto";
import { ConfigurationError } from "./errors.js";

const DIGIT = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

/** A random numeric code, leading zeros kept. `rng` returns an integer in `[0, max)`; it is injectable for tests. */
export function generateCode(length: number, rng: (maxExclusive: number) => number = randomInt): string {
  if (rng === randomInt && Number.isInteger(length) && length >= 1 && length <= 10) {
    let max = 1;
    for (let i = 0; i < length; i++) max *= 10;
    return String(randomInt(max)).padStart(length, "0");
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    const n = rng(10);
    if (!Number.isInteger(n) || n < 0 || n > 9)
      throw new ConfigurationError("random must return an integer from 0 to 9");
    out += DIGIT[n] ?? String(n);
  }
  return out;
}

export const generateSalt = (): string => randomBytes(16).toString("base64url");
/** A random UUID (version 4), so stores with a uuid column can use it as is. */
export const generateId = (): string => randomUUID();

const CODE_SEPARATOR_ASCII = new Uint8Array(128);
for (const code of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x2d]) CODE_SEPARATOR_ASCII[code] = 1;

/** Whitespace, ASCII hyphen, soft hyphen, unicode dashes, and the unicode minus sign. */
function isCodeSeparator(code: number): boolean {
  if (code < 128) return CODE_SEPARATOR_ASCII[code] === 1;
  if (code === 0xa0 || code === 0xad || code === 0x2212) return true;
  if (code >= 0x2010 && code <= 0x2015) return true;
  if (code === 0x1680 || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f) return true;
  if (code === 0x3000 || code === 0xfeff) return true;
  return code >= 0x2000 && code <= 0x200a;
}

/** Spaces and dashes people paste around or inside a code are ignored, including unicode dashes. */
export function normalizeCode(raw: string): string {
  let start = 0;
  const len = raw.length;
  while (start < len && isCodeSeparator(raw.charCodeAt(start))) start++;
  let end = len;
  while (end > start && isCodeSeparator(raw.charCodeAt(end - 1))) end--;
  let needsStrip = false;
  for (let i = start; i < end; i++) {
    if (isCodeSeparator(raw.charCodeAt(i))) {
      needsStrip = true;
      break;
    }
  }
  if (!needsStrip) return start === 0 && end === len ? raw : raw.slice(start, end);
  let out = "";
  for (let i = start; i < end; i++) {
    const c = raw.charCodeAt(i);
    if (!isCodeSeparator(c)) out += raw.charAt(i);
  }
  return out;
}

let cachedSecret: string | undefined;
let cachedKey: KeyObject | undefined;

function hmacKey(secret: string): KeyObject {
  if (cachedKey !== undefined && cachedSecret === secret) return cachedKey;
  cachedSecret = secret;
  cachedKey = createSecretKey(Buffer.from(secret, "utf8"));
  return cachedKey;
}

const mac = (secret: string, ...parts: string[]): string =>
  createHmac("sha256", hmacKey(secret))
    .update(parts.join("\0") + "\0")
    .digest("base64url");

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
