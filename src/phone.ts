import {
  CANADA_AREA_CODES,
  NON_GEOGRAPHIC_AREA_CODES,
  OTHER_NANP_AREA_CODES,
  PREMIUM_AREA_CODES,
  TOLL_FREE_AREA_CODES,
  US_TERRITORY_AREA_CODES,
} from "./area-codes.js";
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

const E164 = /^\+[1-9]\d{6,14}$/;
/** Characters people paste around a number: spaces, punctuation, unicode dashes, and invisible format marks. */
const FORMATTING = /[\s().\-\u00a0\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\u2010-\u2015\u2212]/g;

/** Rejects phone options that cannot work. Called from {@link parsePhone} and from `createOtp`. */
export function assertPhoneOptions(options: PhoneOptions = {}): void {
  const callingCode = options.defaultCallingCode ?? "1";
  if (!/^[1-9]\d{0,2}$/.test(callingCode))
    throw new ConfigurationError("defaultCallingCode must be one to three digits and must not start with 0");
  for (const prefix of options.allow?.prefixes ?? []) {
    if (!/^\+[1-9]\d{0,14}$/.test(prefix))
      throw new ConfigurationError("an allow prefix must be + followed by a calling code, for example +44");
  }
}

function nanpRegionOf(areaCode: string): NanpRegion {
  if (CANADA_AREA_CODES.has(areaCode)) return "CA";
  if (US_TERRITORY_AREA_CODES.has(areaCode)) return "US_TERRITORY";
  if (OTHER_NANP_AREA_CODES.has(areaCode)) return "OTHER_NANP";
  return "US";
}

/**
 * Reads a phone number as people type it and returns its E.164 form, or throws.
 *
 * Accepts spaces, dots, dashes, parentheses and a leading `00` as an international prefix. Rejects letters, extensions,
 * premium-rate and toll-free numbers, malformed +1 numbers and destinations that are not allowed.
 *
 * @throws {InvalidPhoneError}
 */
export function parsePhone(input: string, options: PhoneOptions = {}): PhoneNumber {
  assertPhoneOptions(options);
  const raw = input.trim();
  if (raw === "") throw new InvalidPhoneError("empty");
  if (/[^\d+\s().\-\u00a0\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\u2010-\u2015\u2212]/.test(raw))
    throw new InvalidPhoneError("format");
  let s = raw.replace(FORMATTING, "");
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
    e164 = `+${callingCode}${s.replace(/^0+/, "")}`;
  }
  if (!E164.test(e164)) throw new InvalidPhoneError(/^\+\d+$/.test(e164) ? "length" : "format");

  if (e164.startsWith("+1")) {
    const national = e164.slice(2);
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national) || /^.11/.test(national) || /^...[2-9]11/.test(national))
      throw new InvalidPhoneError(national.length === 10 ? "invalid_number" : "length");
    const area = national.slice(0, 3);
    if (PREMIUM_AREA_CODES.has(area)) throw new InvalidPhoneError("premium_rate");
    if (TOLL_FREE_AREA_CODES.has(area)) throw new InvalidPhoneError("toll_free");
    if (NON_GEOGRAPHIC_AREA_CODES.has(area)) throw new InvalidPhoneError("invalid_number");
    const region = nanpRegionOf(area);
    if (!(options.allow?.nanp ?? ["US", "CA"]).includes(region)) throw new InvalidPhoneError("region_not_allowed");
    return { e164, nanpRegion: region };
  }
  const prefixes = options.allow?.prefixes ?? [];
  if (!prefixes.some((p) => e164.startsWith(p))) throw new InvalidPhoneError("region_not_allowed");
  return { e164, nanpRegion: null };
}

/** Like {@link parsePhone} but returns `null` instead of throwing. */
export function tryParsePhone(input: string, options: PhoneOptions = {}): PhoneNumber | null {
  try {
    return parsePhone(input, options);
  } catch (e) {
    if (e instanceof InvalidPhoneError) return null;
    throw e;
  }
}

/** `+1604•••••23`: enough to recognize your own number, safe to log. */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 7) return "•••";
  const head = e164.startsWith("+1") ? 5 : 4;
  return `${e164.slice(0, head)}${"•".repeat(Math.max(3, e164.length - head - 2))}${e164.slice(-2)}`;
}
