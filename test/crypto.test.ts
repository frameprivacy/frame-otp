import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../src/errors.js";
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
  it("refuses a source that does not return one digit", () => {
    expect(() => generateCode(4, () => 10)).toThrow(ConfigurationError);
    expect(() => generateCode(4, () => 1.5)).toThrow(ConfigurationError);
  });
});

describe("normalizeCode", () => {
  it("drops spaces and dashes", () => {
    expect(normalizeCode(" 123 456 ")).toBe("123456");
    expect(normalizeCode("123-456")).toBe("123456");
    expect(normalizeCode("12\t34\n56")).toBe("123456");
    expect(normalizeCode("123\u2013456")).toBe("123456");
    expect(normalizeCode("123\u2212456")).toBe("123456");
    expect(normalizeCode("123456")).toBe("123456");
    expect(normalizeCode("123\u00ad456")).toBe("123456");
    expect(normalizeCode("123\u2010456")).toBe("123456");
    expect(normalizeCode("123\u2014456")).toBe("123456");
    expect(normalizeCode("123\u2015456")).toBe("123456");
    expect(normalizeCode("\u00a0123\u3000456\u00a0")).toBe("123456");
    expect(normalizeCode("\u2003123\u2028456\ufeff")).toBe("123456");
    expect(normalizeCode(" 123456")).toBe("123456");
    expect(normalizeCode("123456 ")).toBe("123456");
  });
});

describe("hashCode", () => {
  const c = { id: "a", scope: "u1", salt: "x" };
  it("is deterministic and keyed", () => {
    expect(hashCode("k", c, "123456")).toBe(hashCode("k", c, "123456"));
    expect(hashCode("k", c, "123456")).not.toBe(hashCode("other", c, "123456"));
  });
  it("binds the code to the challenge", () => {
    const base = hashCode("k", c, "123456");
    expect(hashCode("k", { ...c, id: "b" }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, scope: "u2" }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, scope: null }, "123456")).not.toBe(base);
    expect(hashCode("k", { ...c, salt: "y" }, "123456")).not.toBe(base);
    expect(hashCode("k", c, "123457")).not.toBe(base);
  });
  it("never contains the code", () => {
    expect(hashCode("k", c, "123456")).not.toContain("123456");
  });
  it("does not let field boundaries blur", () => {
    expect(hashCode("k", { id: "ab", scope: "c", salt: "x" }, "1")).not.toBe(
      hashCode("k", { id: "a", scope: "bc", salt: "x" }, "1"),
    );
  });
  it("keeps the published HMAC-SHA256 outputs", () => {
    expect(hashCode("k", c, "123456")).toBe("JdmP6Hkg7pTC1P2h7beuK5P-djofUELttDyhpxoMkB0");
    expect(hashCode("k", { ...c, scope: null }, "123456")).toBe("aYmFdzwJHLfBc4oeDT22F34198ofBW-JVs3JDVsQ_Ks");
    expect(hashCode("", c, "123456")).toBe("5L7N82pLCr2mTjiQiFqTLWRbKMBTyVi04zVfb06vs6E");
  });
});

describe("keyedHash, salts and ids", () => {
  it("separates domains", () => {
    expect(keyedHash("k", "a", "v")).not.toBe(keyedHash("k", "b", "v"));
    expect(keyedHash("k", "a", "v")).toBe(keyedHash("k", "a", "v"));
    expect(keyedHash("k", "subject", "+16045550123")).toBe("1ihojVPrUdnnKjcWYHLdXSOA9R74cFt334hjDP8n7Z0");
    expect(keyedHash("k", "rl:send:subject", "+16045550123")).toBe("27kOaY_oP6z59ghkOkXeZmeoXQhCJ9r2WVqRPAHQYn8");
  });
  it("makes unique salts and ids", () => {
    expect(generateSalt()).not.toBe(generateSalt());
    expect(generateId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(generateSalt()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
  it("keeps the salt at 16 bytes and the code hash at 32 bytes", () => {
    const salt = generateSalt();
    const hash = hashCode("k", { id: generateId(), scope: "scope", salt }, "123456");
    expect(Buffer.from(salt, "base64url")).toHaveLength(16);
    expect(Buffer.from(hash, "base64url")).toHaveLength(32);
  });
});

describe("constantTimeEqual", () => {
  it("compares strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("é", "e")).toBe(false);
    expect(
      constantTimeEqual("JdmP6Hkg7pTC1P2h7beuK5P-djofUELttDyhpxoMkB0", "JdmP6Hkg7pTC1P2h7beuK5P-djofUELttDyhpxoMkB0"),
    ).toBe(true);
  });
});
