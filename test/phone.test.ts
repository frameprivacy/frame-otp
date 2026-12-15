import { describe, expect, it } from "vitest";
import {
  CANADA_AREA_CODES,
  NON_GEOGRAPHIC_AREA_CODES,
  OTHER_NANP_AREA_CODES,
  PREMIUM_AREA_CODES,
  TOLL_FREE_AREA_CODES,
  US_TERRITORY_AREA_CODES,
} from "../src/area-codes.js";
import { ConfigurationError, InvalidPhoneError, maskPhone, parsePhone, tryParsePhone } from "../src/index.js";

const reason = (input: string, options?: Parameters<typeof parsePhone>[1]): string | undefined => {
  try {
    parsePhone(input, options);
  } catch (e) {
    return e instanceof InvalidPhoneError ? e.reason : "other";
  }
  return undefined;
};

describe("parsePhone", () => {
  it.each([
    ["+1 604 555 0123", "+16045550123"],
    ["(604) 555-0123", "+16045550123"],
    ["604.555.0123", "+16045550123"],
    ["1 604 555 0123", "+16045550123"],
    ["001 604 555 0123", "+16045550123"],
    ["+1-604-555-0123", "+16045550123"],
    ["  6045550123  ", "+16045550123"],
    ["+1\u00a0780\u2011555 0199", "+17805550199"],
    ["+1\u2212604\u2212555\u22120123", "+16045550123"],
    ["604\u00ad555\u00ad0123", "+16045550123"],
    ["604\u200b555\u200b0123", "+16045550123"],
  ])("reads %s as %s", (input, e164) => {
    expect(parsePhone(input).e164).toBe(e164);
  });

  it("classifies the +1 region", () => {
    expect(parsePhone("604 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("212 555 0123").nanpRegion).toBe("US");
    expect(parsePhone("428 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("753 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("942 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("273 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("568 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("851 555 0123").nanpRegion).toBe("CA");
    expect(parsePhone("787 555 0123", { allow: { nanp: ["US_TERRITORY"] } }).nanpRegion).toBe("US_TERRITORY");
    expect(parsePhone("876 555 0123", { allow: { nanp: ["OTHER_NANP"] } }).nanpRegion).toBe("OTHER_NANP");
  });

  it("refuses destinations that are not allowed by default", () => {
    expect(reason("+1 876 555 0123")).toBe("region_not_allowed"); // Jamaica
    expect(reason("+1 809 555 0123")).toBe("region_not_allowed");
    expect(reason("+1 787 555 0123")).toBe("region_not_allowed"); // Puerto Rico, a US territory
    expect(reason("+44 7700 900123")).toBe("region_not_allowed");
    expect(reason("+1 212 555 0123", { allow: { nanp: ["CA"] } })).toBe("region_not_allowed");
  });

  it("allows other countries only by explicit prefix", () => {
    expect(parsePhone("+44 7700 900123", { allow: { prefixes: ["+44"] } })).toEqual({
      e164: "+447700900123",
      nanpRegion: null,
    });
    expect(reason("+33 6 12 34 56 78", { allow: { prefixes: ["+44"] } })).toBe("region_not_allowed");
    expect(parsePhone("07700 900123", { defaultCallingCode: "44", allow: { prefixes: ["+44"] } }).e164).toBe(
      "+447700900123",
    );
  });

  it("rejects premium, toll-free and malformed numbers", () => {
    expect(reason("+1 900 555 0123")).toBe("premium_rate");
    expect(reason("+1 976 555 0123")).toBe("premium_rate");
    expect(reason("+1 800 555 0123")).toBe("toll_free");
    expect(reason("+1 888 555 0123")).toBe("toll_free");
    expect(reason("+1 111 555 0123")).toBe("invalid_number");
    expect(reason("+1 604 055 0123")).toBe("invalid_number");
    expect(reason("+1 604 911 0123")).toBe("invalid_number");
    expect(reason("+1 911 555 0123")).toBe("invalid_number");
    expect(reason("+1 500 555 0123")).toBe("invalid_number");
    expect(reason("+1 600 555 0123")).toBe("invalid_number");
    expect(reason("+1 700 555 0123")).toBe("invalid_number");
    expect(reason("+1 710 555 0123")).toBe("invalid_number");
    expect(reason("+1 822 555 0123")).toBe("toll_free");
    expect(reason("+1 880 555 0123")).toBe("toll_free");
  });

  it("rejects bad shapes with a reason", () => {
    expect(reason("")).toBe("empty");
    expect(reason("   ")).toBe("empty");
    expect(reason("call me")).toBe("format");
    expect(reason("604-555-0123 x12")).toBe("format");
    expect(reason("+1 604 555 0123 +1")).toBe("format");
    expect(reason("6+04 555 0123")).toBe("format");
    expect(reason("555 0123")).toBe("length");
    expect(reason("+1 604 555 012")).toBe("length");
    expect(reason("+1 604 555 01234")).toBe("length");
    expect(reason("+")).toBe("format");
    expect(reason("+123")).toBe("length");
    expect(reason("+0 604 555 0123")).toBe("length");
    expect(reason("+1234567890123456")).toBe("length");
  });

  it("rejects phone options that cannot work", () => {
    expect(() => parsePhone("604 555 0123", { defaultCallingCode: "abc" })).toThrow(ConfigurationError);
    expect(() => parsePhone("+44 7700 900123", { allow: { prefixes: ["+"] } })).toThrow(ConfigurationError);
    expect(() => tryParsePhone("604 555 0123", { defaultCallingCode: "0" })).toThrow(ConfigurationError);
  });

  it("keeps area code sets disjoint", () => {
    const seen = new Map<string, string>();
    const sets: readonly (readonly [string, ReadonlySet<string>])[] = [
      ["CA", CANADA_AREA_CODES],
      ["US_TERRITORY", US_TERRITORY_AREA_CODES],
      ["OTHER_NANP", OTHER_NANP_AREA_CODES],
      ["premium", PREMIUM_AREA_CODES],
      ["toll_free", TOLL_FREE_AREA_CODES],
      ["non_geographic", NON_GEOGRAPHIC_AREA_CODES],
    ];
    for (const [name, set] of sets) {
      for (const code of set) {
        expect(seen.get(code), code).toBeUndefined();
        seen.set(code, name);
      }
    }
  });

  it("tryParsePhone returns null instead of throwing", () => {
    expect(tryParsePhone("nope")).toBeNull();
    expect(tryParsePhone("604 555 0123")?.e164).toBe("+16045550123");
  });
});

describe("maskPhone", () => {
  it("keeps the start and the last two digits", () => {
    expect(maskPhone("+16045550123")).toBe("+1604•••••23");
    expect(maskPhone("+447700900123")).toBe("+447•••••••23");
  });
  it("hides short junk entirely", () => {
    expect(maskPhone("+123")).toBe("•••");
  });
  it("never reveals the middle of a number", () => {
    expect(maskPhone("+16045550123")).not.toContain("5550");
  });
});
