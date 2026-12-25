import { describe, expect, it } from "vitest";
import { MemoryChallengeStore, MemoryRateLimiter, MemorySender, type ChallengeRecord } from "../src/index.js";

const rec = (id: string, over: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  id,
  scope: null,
  subjectKey: "s",
  salt: "x",
  codeHash: "h",
  status: "pending",
  attempts: 0,
  maxAttempts: 2,
  createdAt: 1,
  expiresAt: 100,
  updatedAt: 1,
  ...over,
});
const ref = { scope: null, subjectKey: "s" };

describe("MemoryChallengeStore (the store contract)", () => {
  it("returns null for unknown subjects and ids", async () => {
    const s = new MemoryChallengeStore();
    expect(await s.getLatest(ref)).toBeNull();
    expect(await s.getById("nope")).toBeNull();
  });

  it("replacePending cancels the old pending challenge and returns the newest as latest", async () => {
    const s = new MemoryChallengeStore();
    await s.replacePending(ref, rec("a"));
    await s.replacePending(ref, rec("b", { createdAt: 5 }));
    expect((await s.getById("a"))?.status).toBe("cancelled");
    expect((await s.getLatest(ref))?.id).toBe("b");
  });

  it("keeps getLatest on the newest record after many replacements", async () => {
    const s = new MemoryChallengeStore();
    for (let i = 0; i < 50; i++) await s.replacePending(ref, rec(`id-${String(i)}`, { createdAt: i }));
    expect((await s.getLatest(ref))?.id).toBe("id-49");
    expect(s.all()).toHaveLength(50);
    expect(s.all().filter((r) => r.status === "pending")).toHaveLength(1);
    expect(s.all().filter((r) => r.status === "cancelled")).toHaveLength(49);
  });

  it("does not touch finished challenges or other subjects", async () => {
    const s = new MemoryChallengeStore();
    await s.replacePending(ref, rec("a"));
    await s.transition("a", "pending", "verified", 2);
    await s.replacePending({ scope: null, subjectKey: "other" }, rec("o", { subjectKey: "other" }));
    await s.replacePending(ref, rec("b"));
    expect((await s.getById("a"))?.status).toBe("verified");
    expect((await s.getById("o"))?.status).toBe("pending");
  });

  it("keeps scopes separate", async () => {
    const s = new MemoryChallengeStore();
    await s.replacePending({ scope: "u1", subjectKey: "s" }, rec("a", { scope: "u1" }));
    expect(await s.getLatest({ scope: "u2", subjectKey: "s" })).toBeNull();
  });

  it("incrementAttempts counts up to the cap and never beyond", async () => {
    const s = new MemoryChallengeStore();
    await s.replacePending(ref, rec("a"));
    expect(await s.incrementAttempts("a", 9)).toMatchObject({ counted: true, record: { attempts: 1, updatedAt: 9 } });
    expect(await s.incrementAttempts("a", 9)).toMatchObject({ counted: true, record: { attempts: 2 } });
    expect(await s.incrementAttempts("a", 9)).toMatchObject({ counted: false, record: { attempts: 2 } });
  });

  it("incrementAttempts is null for anything not pending", async () => {
    const s = new MemoryChallengeStore();
    expect(await s.incrementAttempts("none", 1)).toBeNull();
    await s.replacePending(ref, rec("a"));
    await s.transition("a", "pending", "locked", 2);
    expect(await s.incrementAttempts("a", 3)).toBeNull();
  });

  it("transition is a compare-and-set", async () => {
    const s = new MemoryChallengeStore();
    await s.replacePending(ref, rec("a"));
    expect(await s.transition("a", "approved", "verified", 2)).toBe(false);
    expect(await s.transition("a", "pending", "approved", 3)).toBe(true);
    expect(await s.transition("a", "pending", "approved", 4)).toBe(false);
    expect(await s.getById("a")).toMatchObject({ status: "approved", updatedAt: 3 });
    expect(await s.transition("missing", "pending", "approved", 1)).toBe(false);
  });
});

describe("MemoryRateLimiter", () => {
  it("allows up to the limit, then refuses with a retry time", async () => {
    let now = 1000;
    const l = new MemoryRateLimiter(() => now);
    const rule = { limit: 2, windowMs: 100 };
    expect(await l.consume("k", rule)).toEqual({ allowed: true, retryAfterMs: 0 });
    expect(await l.consume("k", rule)).toEqual({ allowed: true, retryAfterMs: 0 });
    now += 30;
    expect(await l.consume("k", rule)).toEqual({ allowed: false, retryAfterMs: 70 });
    now += 70;
    expect((await l.consume("k", rule)).allowed).toBe(true);
  });

  it("counts keys separately", async () => {
    const l = new MemoryRateLimiter();
    const rule = { limit: 1, windowMs: 60_000 };
    expect((await l.consume("a", rule)).allowed).toBe(true);
    expect((await l.consume("b", rule)).allowed).toBe(true);
    expect((await l.consume("a", rule)).allowed).toBe(false);
  });

  it("does not forget a long window while sweeping a short one", async () => {
    let now = 0;
    const l = new MemoryRateLimiter(() => now);
    expect((await l.consume("long", { limit: 1, windowMs: 60_000 })).allowed).toBe(true);
    for (let i = 0; i < 50_000; i++) await l.consume(`s${String(i)}`, { limit: 1, windowMs: 10 });
    now += 20;
    await l.consume("fresh", { limit: 1, windowMs: 10 });
    expect((await l.consume("long", { limit: 1, windowMs: 60_000 })).allowed).toBe(false);
  });

  it("sweeps expired windows when it grows large", async () => {
    let now = 0;
    const l = new MemoryRateLimiter(() => now);
    const rule = { limit: 1, windowMs: 10 };
    for (let i = 0; i < 50_001; i++) await l.consume(`k${String(i)}`, rule);
    now += 20;
    await l.consume("fresh", rule);
    await l.consume("another", rule);
    expect((await l.consume("k1", rule)).allowed).toBe(true);
  });
});

describe("MemorySender", () => {
  it("records messages and finds the latest code", async () => {
    const s = new MemorySender();
    expect(s.lastCode("+1")).toBeUndefined();
    const r = await s.send({ to: "+1", body: "code 123456 ok" });
    expect(r).toEqual({ id: "memory-1", provider: "memory", delivered: true });
    await s.send({ to: "+1", body: "code 654321 ok" });
    await s.send({ to: "+2", body: "code 111111 ok" });
    expect(s.lastCode("+1")).toBe("654321");
    expect(s.lastCode("+3")).toBeUndefined();
  });
});
