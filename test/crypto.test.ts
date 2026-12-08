import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  generateCode,
  generateId,
  generateSalt,
  hashCode,
  keyedHash,
  normalizeCode,
} from "../src/crypto.js";

describe("generateCode", () => {
  it("makes digits of the requested length, zeros kept", () => {
    expect(generateCode(6, () => 0)).toBe("000000");
    expect(generateCode(4, () => 9)).toBe("9999");
    for (let i = 0; i < 200; i++) expect(generateCode(6)).toMatch(/^\d{6}$/);
  });
  it("is not constant", () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateCode(6)));
    expect(seen.size).toBeGreaterThan(40);
  });
  it("draws each digit from the injected source", () => {
    let n = 0;
    expect(generateCode(5, () => n++ % 10)).toBe("01234");
  });
});

describe("normalizeCode", () => {
  it("drops spaces and dashes", () => {
    expect(normalizeCode(" 123 456 ")).toBe("123456");
    expect(normalizeCode("123-456")).toBe("123456");
    expect(normalizeCode("12\t34\n56")).toBe("123456");
  });
});

describe("hashCode", () => {
  const c = { id: "a", scope: "u1", subjectKey: "s", salt: "x" };
  it("is deterministic and keyed", () => {
    expect(hashCode("k", c, "123456")).toBe(hashCode("k", c, "123456"));
    expect(hashCode("k", c, "123456")).not.toBe(hashCode("other", c, "123456"));
  });
  it("binds the code to the challenge", () => {
    const base = hashCode("k", c, "123456");
    expect(hashCode("k", { ...c, id: "b" }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, scope: "u2" }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, scope: null }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, subjectKey: "t" }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, salt: "y" }, "123456")).not.toBe(base);
    expect(hashCode("k", c, "123457")).not.toBe(base);
  });
  it("never contains the code", () => {
    expect(hashCode("k", c, "123456")).not.toContain("123456");
  });
  it("does not let field boundaries blur", () => {
    expect(hashCode("k", { id: "ab", scope: "c", subjectKey: "s", salt: "x" }, "1")).not.toBe(
      hashCode("k", { id: "a", scope: "bc", subjectKey: "s", salt: "x" }, "1"),
    );
  });
});

describe("keyedHash, salts and ids", () => {
  it("separates domains", () => {
    expect(keyedHash("k", "a", "v")).not.toBe(keyedHash("k", "b", "v"));
    expect(keyedHash("k", "a", "v")).toBe(keyedHash("k", "a", "v"));
  });
  it("makes unique salts and ids", () => {
    expect(generateSalt()).not.toBe(generateSalt());
    expect(generateId()).toMatch(/^[0-9a-f]{32}$/);
    expect(generateSalt()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe("constantTimeEqual", () => {
  it("compares strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });
});
