import { AREA_BLOCK, AREA_REGION } from "./area-codes.js";
import { ConfigurationError, InvalidPhoneError } from "./errors.js";

/** Where a +1 number belongs. `null` for numbers outside the +1 plan. */
export type NanpRegion = "US" | "CA" | "US_TERRITORY" | "OTHER_NANP";

export interface PhoneNumber {
  /** The canonical form, `+` followed by 7 to 15 digits. */
  readonly e164: string;
  /** Set for +1 numbers. `null` for any other country code. */
  readonly nanpRegion: NanpRegion | null;
}

export interface PhoneOptions {
  /**
   * Country code assumed when the input has no `+`. Default `"1"`. For `"1"` a ten digit number, or eleven digits
   * starting with 1, is accepted. For any other code, the digits are appended after dropping leading zeros.
   */
  defaultCallingCode?: string;
  /**
   * Destinations that may receive a text. The default is deliberately narrow: US and Canada only, which also blocks
   * the Caribbean +1 area codes that dominate SMS-pumping fraud.
   */
  allow?: {
    /** +1 regions to allow. Default `["US", "CA"]`. */
    nanp?: readonly NanpRegion[];
    /** Extra E.164 prefixes to allow outside +1, for example `["+44"]`. Default none. */
    prefixes?: readonly string[];
  };
}

const DEFAULT_PHONE_OPTIONS: PhoneOptions = Object.freeze({});
const REGION_NAME: readonly NanpRegion[] = ["US", "CA", "US_TERRITORY", "OTHER_NANP"];
const DEFAULT_NANP_MASK = 0b0011; // US | CA

const BULLETS = "••••••••••••••••";

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/** 0 invalid, 1 digit, 2 plus, 3 formatting. Same alphabet as the original phone regexes. */
const PHONE_CHAR_ASCII = new Uint8Array(128);
for (let code = 48; code <= 57; code++) PHONE_CHAR_ASCII[code] = 1;
PHONE_CHAR_ASCII[43] = 2;
for (const code of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x28, 0x29, 0x2d, 0x2e]) PHONE_CHAR_ASCII[code] = 3;

function phoneCharKind(code: number): number {
  if (code < 128) return PHONE_CHAR_ASCII[code] ?? 0;
  if (code === 0xa0 || (code >= 0x2010 && code <= 0x2015)) return 3;
  if (code === 0x1680 || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f) return 3;
  if (code === 0x3000 || code === 0xfeff || (code >= 0x2000 && code <= 0x200a)) return 3;
  return 0;
}

function isCallingCode(value: string): boolean {
  const len = value.length;
  if (len < 1 || len > 3) return false;
  const first = value.charCodeAt(0);
  if (first < 49 || first > 57) return false;
  for (let i = 1; i < len; i++) if (!isDigit(value.charCodeAt(i))) return false;
  return true;
}

function isAllowPrefix(value: string): boolean {
  const len = value.length;
  if (len < 2 || len > 16) return false;
  if (value.charCodeAt(0) !== 43) return false;
  const first = value.charCodeAt(1);
  if (first < 49 || first > 57) return false;
  for (let i = 2; i < len; i++) if (!isDigit(value.charCodeAt(i))) return false;
  return true;
}

/** Rejects phone options that cannot work. Called from {@link parsePhone} and from `createOtp`. */
export function assertPhoneOptions(options: PhoneOptions = {}): void {
  const callingCode = options.defaultCallingCode ?? "1";
  if (!isCallingCode(callingCode))
    throw new ConfigurationError("defaultCallingCode must be one to three digits and must not start with 0");
  for (const prefix of options.allow?.prefixes ?? []) {
    if (!isAllowPrefix(prefix))
      throw new ConfigurationError("an allow prefix must be + followed by a calling code, for example +44");
  }
}

function nanpMask(nanp: readonly NanpRegion[] | undefined): number {
  if (nanp === undefined) return DEFAULT_NANP_MASK;
  let mask = 0;
  for (const region of nanp) {
    if (region === "US") mask |= 1;
    else if (region === "CA") mask |= 2;
    else if (region === "US_TERRITORY") mask |= 4;
    else mask |= 8;
  }
  return mask;
}

function stripPhone(raw: string): string {
  let out = "";
  let changed = false;
  for (let i = 0; i < raw.length; i++) {
    const kind = phoneCharKind(raw.charCodeAt(i));
    if (kind === 3) {
      changed = true;
      continue;
    }
    if (kind !== 1 && kind !== 2) throw new InvalidPhoneError("format");
    out += raw.charAt(i);
  }
  return changed ? out : raw;
}

function isE164Digits(e164: string): boolean {
  const len = e164.length;
  if (len < 8 || len > 16) return false;
  if (e164.charCodeAt(0) !== 43) return false;
  const first = e164.charCodeAt(1);
  if (first < 49 || first > 57) return false;
  for (let i = 2; i < len; i++) if (!isDigit(e164.charCodeAt(i))) return false;
  return true;
}

function isPlusDigits(e164: string): boolean {
  if (e164.length < 2 || e164.charCodeAt(0) !== 43) return false;
  for (let i = 1; i < e164.length; i++) if (!isDigit(e164.charCodeAt(i))) return false;
  return true;
}

function dropLeadingZeros(digits: string): string {
  let i = 0;
  while (i < digits.length && digits.charCodeAt(i) === 48) i++;
  return i === 0 ? digits : digits.slice(i);
}

/**
 * Reads a phone number as people type it and returns its E.164 form, or throws.
 *
 * Accepts spaces, dots, dashes, parentheses and a leading `00` as an international prefix. Rejects letters, extensions,
 * premium-rate and toll-free numbers, malformed +1 numbers and destinations that are not allowed.
 *
 * @throws {InvalidPhoneError}
 */
export function parsePhone(input: string, options: PhoneOptions = DEFAULT_PHONE_OPTIONS): PhoneNumber {
  if (options !== DEFAULT_PHONE_OPTIONS) assertPhoneOptions(options);
  const raw = input.trim();
  if (raw === "") throw new InvalidPhoneError("empty");
  let s = stripPhone(raw);
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (s.includes("+") && (!s.startsWith("+") || s.slice(1).includes("+"))) throw new InvalidPhoneError("format");

  const callingCode = options.defaultCallingCode ?? "1";
  let e164: string;
  if (s.startsWith("+")) {
    e164 = s;
  } else if (callingCode === "1") {
    if (s.length === 10) e164 = `+1${s}`;
    else if (s.length === 11 && s.startsWith("1")) e164 = `+${s}`;
    else throw new InvalidPhoneError("length");
  } else {
    e164 = `+${callingCode}${dropLeadingZeros(s)}`;
  }
  if (!isE164Digits(e164)) throw new InvalidPhoneError(isPlusDigits(e164) ? "length" : "format");

  if (e164.startsWith("+1")) {
    const national = e164.slice(2);
    if (national.length !== 10) throw new InvalidPhoneError("length");
    const a0 = national.charCodeAt(0);
    const a1 = national.charCodeAt(1);
    const a2 = national.charCodeAt(2);
    const x0 = national.charCodeAt(3);
    const x1 = national.charCodeAt(4);
    const x2 = national.charCodeAt(5);
    if (a0 < 50 || a0 > 57 || x0 < 50 || x0 > 57) throw new InvalidPhoneError("invalid_number");
    if (a1 === 49 && a2 === 49) throw new InvalidPhoneError("invalid_number");
    if (x1 === 49 && x2 === 49) throw new InvalidPhoneError("invalid_number");
    const area = (a0 - 48) * 100 + (a1 - 48) * 10 + (a2 - 48);
    const blocked = AREA_BLOCK[area];
    if (blocked === 1) throw new InvalidPhoneError("premium_rate");
    if (blocked === 2) throw new InvalidPhoneError("toll_free");
    if (blocked === 3) throw new InvalidPhoneError("invalid_number");
    const regionIndex = AREA_REGION[area] ?? 0;
    const region = REGION_NAME[regionIndex] ?? "US";
    if ((nanpMask(options.allow?.nanp) & (1 << regionIndex)) === 0) throw new InvalidPhoneError("region_not_allowed");
    return { e164, nanpRegion: region };
  }
  const prefixes = options.allow?.prefixes ?? [];
  if (!prefixes.some((p) => e164.startsWith(p))) throw new InvalidPhoneError("region_not_allowed");
  return { e164, nanpRegion: null };
}

/** Like {@link parsePhone} but returns `null` instead of throwing. */
export function tryParsePhone(input: string, options: PhoneOptions = DEFAULT_PHONE_OPTIONS): PhoneNumber | null {
  try {
    return parsePhone(input, options);
  } catch (e) {
    if (e instanceof InvalidPhoneError) return null;
    throw e;
  }
}

function digitCount(value: string): number {
  let n = 0;
  for (let i = 0; i < value.length; i++) if (isDigit(value.charCodeAt(i))) n++;
  return n;
}

/** `+1604•••••23`: enough to recognize your own number, safe to log. */
export function maskPhone(e164: string): string {
  if (digitCount(e164) < 7) return "•••";
  const head = e164.startsWith("+1") ? 5 : 4;
  const hidden = Math.max(3, e164.length - head - 2);
  const dots = hidden <= BULLETS.length ? BULLETS.slice(0, hidden) : "•".repeat(hidden);
  return `${e164.slice(0, head)}${dots}${e164.slice(-2)}`;
}
