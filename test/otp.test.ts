import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CodeExpiredError,
  ConfigurationError,
  createOtp,
  InvalidCodeError,
  InvalidPhoneError,
  MalformedCodeError,
  MemoryChallengeStore,
  NoActiveChallengeError,
  OtpError,
  RateLimitedError,
  ResendCooldownError,
  SendFailedError,
  TooManyAttemptsError,
  type ChallengeRecord,
  type ChallengeStore,
  type OtpConfig,
  type Sender,
} from "../src/index.js";
import { PHONE, PHONE_TYPED, setup, wrongCode } from "./helpers.js";

function viewStore(inner: MemoryChallengeStore, view: (record: ChallengeRecord) => ChallengeRecord): ChallengeStore {
  return {
    getLatest: async (subject) => {
      const record = await inner.getLatest(subject);
      return record ? view(record) : null;
    },
    getById: async (id) => {
      const record = await inner.getById(id);
      return record ? view(record) : null;
    },
    replacePending: (subject, record) => inner.replacePending(subject, record),
    incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
    transition: (id, from, to, now) => inner.transition(id, from, to, now),
  };
}

describe("startVerification", () => {
  it("sends a six digit code to the normalized number", async () => {
    const { otp, sender, code } = setup();
    const r = await otp.startVerification({ to: PHONE_TYPED });
    expect(r.to).toBe(PHONE);
    expect(r.maskedTo).toBe("+1604•••••23");
    expect(r.delivered).toBe(true);
    expect(r.provider).toBe("memory");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.to).toBe(PHONE);
    expect(code()).toMatch(/^\d{6}$/);
    expect(sender.sent[0]?.body).toContain("expires in 5 minutes");
  });

  it("reports the expiry and the earliest resend", async () => {
    const { otp, time } = setup();
    const r = await otp.startVerification({ to: PHONE });
    expect(r.expiresAt).toBe(time.now + 5 * 60_000);
    expect(r.resendAvailableAt).toBe(time.now + 30_000);
  });

  it("uses a custom message and brand", async () => {
    const { otp, sender } = setup({
      brand: "Frame",
      message: ({ code, brand, ttlMinutes }) => `${brand}: ${code} (${String(ttlMinutes)} min)`,
    });
    await otp.startVerification({ to: PHONE });
    expect(sender.sent[0]?.body).toMatch(/^Frame: \d{6} \(5 min\)$/);
  });

  it("rejects numbers it cannot read or may not text", async () => {
    const { otp, sender } = setup();
    await expect(otp.startVerification({ to: "hello" })).rejects.toBeInstanceOf(InvalidPhoneError);
    await expect(otp.startVerification({ to: "+1 876 555 0123" })).rejects.toMatchObject({
      code: "invalid_phone",
      reason: "region_not_allowed",
    });
    expect(sender.sent).toHaveLength(0);
  });

  it("stores no code, no phone number and no secret", async () => {
    const { otp, store, code } = setup();
    await otp.startVerification({ to: PHONE, scope: "user-1" });
    const dump = JSON.stringify(store.all());
    expect(dump).not.toContain(code());
    expect(dump).not.toContain("5550123");
    expect(dump).not.toContain("test-secret");
    expect(store.all()[0]?.scope).toBe("user-1");
  });

  it("defaults to a sender that delivers nothing", async () => {
    const otp = createOtp({ store: new MemoryChallengeStore() });
    const r = await otp.startVerification({ to: PHONE });
    expect(r).toMatchObject({ delivered: false, provider: "noop" });
  });
});

describe("resend", () => {
  it("is blocked during the cooldown, then replaces the old code", async () => {
    const { otp, advance, store, code } = setup();
    await otp.startVerification({ to: PHONE });
    const first = code();
    advance(10_000);
    const err = await otp.startVerification({ to: PHONE }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResendCooldownError);
    expect((err as ResendCooldownError).retryAfterMs).toBe(20_000);
    advance(20_000);
    const second = await otp.startVerification({ to: PHONE });
    expect(store.all().filter((r) => r.status === "pending")).toHaveLength(1);
    expect(store.all().filter((r) => r.status === "cancelled")).toHaveLength(1);
    // The first code no longer works (unless the two happen to be equal).
    const c2 = code();
    if (c2 !== first) expect((await otp.checkCode({ to: PHONE, code: first })).status).toBe("invalid_code");
    expect((await otp.checkCode({ to: PHONE, code: c2 })).status).toBe("approved");
    expect(second.challengeId).not.toBe("");
  });

  it("a refused resend does not kill the live code", async () => {
    const { otp, advance, code } = setup();
    await otp.startVerification({ to: PHONE });
    advance(5_000);
    await expect(otp.startVerification({ to: PHONE })).rejects.toBeInstanceOf(ResendCooldownError);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("can be switched off", async () => {
    const { otp } = setup({ config: { resendCooldownMs: 0 } });
    await otp.startVerification({ to: PHONE });
    await otp.startVerification({ to: PHONE });
  });
});

describe("checkCode", () => {
  it("approves the right code once", async () => {
    const { otp, code, events } = setup();
    const s = await otp.startVerification({ to: PHONE_TYPED, scope: "u" });
    const r = await otp.checkCode({ to: PHONE, code: code(), scope: "u" });
    expect(r).toEqual({ status: "approved", challengeId: s.challengeId, to: PHONE });
    expect(events.map((e) => e.type)).toEqual(["code_sent", "code_approved"]);
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "u" })).status).toBe("no_challenge");
  });

  it("accepts spaces and dashes in the typed code", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE });
    const c = code();
    expect((await otp.checkCode({ to: PHONE, code: `${c.slice(0, 3)} ${c.slice(3)}` })).status).toBe("approved");
  });

  it("counts wrong codes and then locks", async () => {
    const { otp, code, events } = setup();
    await otp.startVerification({ to: PHONE });
    const bad = wrongCode(code());
    for (let left = 4; left >= 1; left--) {
      expect(await otp.checkCode({ to: PHONE, code: bad })).toMatchObject({
        status: "invalid_code",
        attemptsRemaining: left,
      });
    }
    expect((await otp.checkCode({ to: PHONE, code: bad })).status).toBe("locked");
    // Even the right code is refused once locked.
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("locked");
    expect(events.some((e) => e.type === "challenge_locked")).toBe(true);
  });

  it("a new code after a lockout works", async () => {
    const { otp, code, advance } = setup({ config: { maxAttempts: 2 } });
    await otp.startVerification({ to: PHONE });
    const bad = wrongCode(code());
    await otp.checkCode({ to: PHONE, code: bad });
    expect((await otp.checkCode({ to: PHONE, code: bad })).status).toBe("locked");
    advance(31_000);
    await otp.startVerification({ to: PHONE });
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("expires", async () => {
    const { otp, code, advance, store } = setup();
    await otp.startVerification({ to: PHONE });
    advance(5 * 60_000);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("expired");
    expect(store.all()[0]?.status).toBe("expired");
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("expired");
  });

  it("reports no_challenge when the attempt can no longer be counted", async () => {
    const inner = new MemoryChallengeStore();
    const store: ChallengeStore = {
      getLatest: (s) => inner.getLatest(s),
      getById: (id) => inner.getById(id),
      replacePending: (s, r) => inner.replacePending(s, r),
      incrementAttempts: () => Promise.resolve(null),
      transition: (id, from, to, now) => inner.transition(id, from, to, now),
    };
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE });
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("no_challenge");
    expect(inner.all()[0]?.attempts).toBe(0);
  });

  it("still accepts a code in the last millisecond", async () => {
    const { otp, code, advance } = setup();
    await otp.startVerification({ to: PHONE });
    advance(5 * 60_000 - 1);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("does not burn an attempt on a malformed code", async () => {
    const { otp, store, code } = setup();
    await otp.startVerification({ to: PHONE });
    for (const bad of ["", "12", "abcdef", "1234567", "12345a"])
      expect(await otp.checkCode({ to: PHONE, code: bad })).toEqual({ status: "malformed_code" });
    expect(store.all()[0]?.attempts).toBe(0);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("reports no_challenge when nothing was sent", async () => {
    const { otp } = setup();
    expect(await otp.checkCode({ to: PHONE, code: "123456" })).toEqual({ status: "no_challenge" });
  });

  it("names a one minute lifetime in the singular and a short one in seconds", async () => {
    const minute = setup({ config: { ttlMs: 60_000, resendCooldownMs: 0 } });
    await minute.otp.startVerification({ to: PHONE });
    expect(minute.sender.sent[0]?.body).toMatch(
      /^Verification code: \d{6}\. It expires in 1 minute\. Never share it\.$/,
    );
    const brief = setup({ config: { ttlMs: 10_000, resendCooldownMs: 0 } });
    await brief.otp.startVerification({ to: PHONE });
    expect(brief.sender.sent[0]?.body).toContain("expires in 10 seconds");
  });

  it("accepts a unicode dash in the typed code", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE });
    const c = code();
    expect((await otp.checkCode({ to: PHONE, code: `${c.slice(0, 3)}\u2013${c.slice(3)}` })).status).toBe("approved");
  });

  it("accepts a zero-width space in the typed code", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE });
    const c = code();
    expect((await otp.checkCode({ to: PHONE, code: `${c.slice(0, 3)}\u200b${c.slice(3)}` })).status).toBe("approved");
  });

  it("treats an empty scope as no scope", async () => {
    const { otp, code, store } = setup();
    await otp.startVerification({ to: PHONE, scope: "" });
    expect(store.all()[0]?.scope).toBeNull();
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("still accepts a challenge stored with an empty scope", async () => {
    const inner = new MemoryChallengeStore();
    const store = viewStore(inner, (r) => ({ ...r, scope: "" }));
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE });
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "" })).status).toBe("approved");
  });

  it("keeps scopes apart", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE, scope: "alice" });
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "bob" })).status).toBe("no_challenge");
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("no_challenge");
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "alice" })).status).toBe("approved");
  });

  it("rejects an unreadable number", async () => {
    const { otp } = setup();
    await expect(otp.checkCode({ to: "nope", code: "123456" })).rejects.toBeInstanceOf(InvalidPhoneError);
  });

  it("honours a different code length", async () => {
    const { otp, code } = setup({ config: { codeLength: 8 } });
    await otp.startVerification({ to: PHONE });
    expect(code()).toMatch(/^\d{8}$/);
    expect((await otp.checkCode({ to: PHONE, code: "123456" })).status).toBe("malformed_code");
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("accepts a store that leaves subjectKey empty", async () => {
    const inner = new MemoryChallengeStore();
    const store = viewStore(inner, (r) => ({ ...r, subjectKey: "" }));
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE, scope: "id-1" });
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "id-1" })).status).toBe("approved");
  });

  it("does not count an attempt when the stored scope does not match", async () => {
    const inner = new MemoryChallengeStore();
    const store = viewStore(inner, (r) => ({ ...r, scope: "other" }));
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE, scope: "id-1" });
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "id-1" })).status).toBe("no_challenge");
    expect(inner.all()[0]?.attempts).toBe(0);
  });

  it("does not count an attempt when the stored subject key is a different number", async () => {
    const inner = new MemoryChallengeStore();
    const store = viewStore(inner, (r) => ({ ...r, subjectKey: "someone-else" }));
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE, scope: "id-1" });
    expect((await otp.checkCode({ to: PHONE, code: code(), scope: "id-1" })).status).toBe("no_challenge");
    expect(inner.all()[0]?.attempts).toBe(0);
  });

  it("rejects a scope or address that contains NUL", async () => {
    const { otp, sender } = setup();
    await expect(otp.startVerification({ to: PHONE, scope: "a\0b" })).rejects.toBeInstanceOf(ConfigurationError);
    await expect(otp.checkCode({ to: PHONE, code: "123456", ip: "203.0.113.5\0" })).rejects.toBeInstanceOf(
      ConfigurationError,
    );
    expect(sender.sent).toHaveLength(0);
  });

  it("a different secret cannot see or use another deployment's challenges", async () => {
    const a = setup({ secret: "one" });
    await a.otp.startVerification({ to: PHONE });
    const other = createOtp({ store: a.store, secret: "two", clock: () => a.time.now });
    expect((await other.checkCode({ to: PHONE, code: a.code() })).status).toBe("no_challenge");
  });
});

describe("concurrency", () => {
  it("only one of many parallel submissions of the right code wins", async () => {
    const { otp, code } = setup({ config: { limits: { verifyPerSubject: null, verifyPerIp: null } } });
    await otp.startVerification({ to: PHONE });
    const results = await Promise.all(Array.from({ length: 25 }, () => otp.checkCode({ to: PHONE, code: code() })));
    expect(results.filter((r) => r.status === "approved")).toHaveLength(1);
    expect(
      results.filter((r) => r.status !== "approved").every((r) => r.status === "no_challenge" || r.status === "locked"),
    ).toBe(true);
  });

  it("parallel wrong guesses can never exceed the attempt budget", async () => {
    const { otp, code, store } = setup({ config: { limits: { verifyPerSubject: null, verifyPerIp: null } } });
    await otp.startVerification({ to: PHONE });
    const bad = wrongCode(code());
    const results = await Promise.all(Array.from({ length: 40 }, () => otp.checkCode({ to: PHONE, code: bad })));
    expect(results.filter((r) => r.status === "invalid_code")).toHaveLength(4);
    expect(store.all()[0]?.attempts).toBeLessThanOrEqual(5);
    expect(results.some((r) => r.status === "locked")).toBe(true);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("locked");
  });

  it("parallel starts leave exactly one pending challenge", async () => {
    const { otp, store } = setup({ config: { resendCooldownMs: 0 } });
    await Promise.all(Array.from({ length: 4 }, () => otp.startVerification({ to: PHONE })));
    expect(store.all().filter((r) => r.status === "pending")).toHaveLength(1);
  });
});

describe("markVerified", () => {
  it("finalizes an approved check once", async () => {
    const { otp, code, time, events } = setup();
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    expect(await otp.markVerified({ challengeId: r.challengeId })).toEqual({
      challengeId: r.challengeId,
      verifiedAt: time.now,
    });
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(NoActiveChallengeError);
    expect(events.at(-1)?.type).toBe("verified");
  });

  it("reports no active challenge when finalize loses the race", async () => {
    const inner = new MemoryChallengeStore();
    const store: ChallengeStore = {
      getLatest: (s) => inner.getLatest(s),
      getById: (id) => inner.getById(id),
      replacePending: (s, r) => inner.replacePending(s, r),
      incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
      transition: (id, from, to, now) =>
        from === "approved" && to === "verified" ? Promise.resolve(false) : inner.transition(id, from, to, now),
    };
    const { otp, code } = setup({ store });
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(NoActiveChallengeError);
    expect(inner.all()[0]?.status).toBe("approved");
  });

  it("refuses a challenge that was never approved", async () => {
    const { otp } = setup();
    const s = await otp.startVerification({ to: PHONE });
    await expect(otp.markVerified({ challengeId: s.challengeId })).rejects.toBeInstanceOf(NoActiveChallengeError);
    await expect(otp.markVerified({ challengeId: "unknown" })).rejects.toBeInstanceOf(NoActiveChallengeError);
  });

  it("reports no active challenge when verification won the race with expiry", async () => {
    const inner = new MemoryChallengeStore();
    const store: ChallengeStore = {
      getLatest: (s) => inner.getLatest(s),
      getById: (id) => inner.getById(id),
      replacePending: (s, r) => inner.replacePending(s, r),
      incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
      transition: async (id, from, to, now) => {
        if (from === "approved" && to === "expired") {
          await inner.transition(id, "approved", "verified", now);
          return false;
        }
        return inner.transition(id, from, to, now);
      },
    };
    const { otp, code, advance } = setup({ store });
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    advance(5 * 60_000 + 1);
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(NoActiveChallengeError);
    expect(inner.all()[0]?.status).toBe("verified");
  });

  it("still reports expiry when the approval window passed and the row was not verified", async () => {
    const inner = new MemoryChallengeStore();
    const store: ChallengeStore = {
      getLatest: (s) => inner.getLatest(s),
      getById: (id) => inner.getById(id),
      replacePending: (s, r) => inner.replacePending(s, r),
      incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
      transition: (id, from, to, now) =>
        from === "approved" && to === "expired" ? Promise.resolve(false) : inner.transition(id, from, to, now),
    };
    const { otp, code, advance } = setup({ store });
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    advance(5 * 60_000 + 1);
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(CodeExpiredError);
    expect(inner.all()[0]?.status).toBe("approved");
  });

  it("still finalizes an approval in the last millisecond", async () => {
    const { otp, code, advance } = setup();
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    advance(5 * 60_000 - 1);
    expect((await otp.markVerified({ challengeId: r.challengeId })).challengeId).toBe(r.challengeId);
  });

  it("refuses an approval once the window has fully elapsed", async () => {
    const { otp, code, advance, store } = setup();
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    advance(5 * 60_000);
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(CodeExpiredError);
    expect(store.all()[0]?.status).toBe("expired");
  });

  it("gives up when the approval window passes", async () => {
    const { otp, code, advance, store } = setup();
    await otp.startVerification({ to: PHONE });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    if (r.status !== "approved") throw new Error("expected approved");
    advance(5 * 60_000 + 1);
    await expect(otp.markVerified({ challengeId: r.challengeId })).rejects.toBeInstanceOf(CodeExpiredError);
    expect(store.all()[0]?.status).toBe("expired");
  });

  it("an approved code cannot be reused for a second approval", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE });
    const c = code();
    await otp.checkCode({ to: PHONE, code: c });
    expect((await otp.checkCode({ to: PHONE, code: c })).status).toBe("no_challenge");
  });
});

describe("verifyCode", () => {
  it("returns a verification for the right code", async () => {
    const { otp, code } = setup();
    await otp.startVerification({ to: PHONE });
    expect((await otp.verifyCode({ to: PHONE, code: code() })).verifiedAt).toBeGreaterThan(0);
  });

  it("throws a typed error for every failure", async () => {
    const { otp, code, advance } = setup({ config: { maxAttempts: 2 } });
    await expect(otp.verifyCode({ to: PHONE, code: "123456" })).rejects.toBeInstanceOf(NoActiveChallengeError);
    await otp.startVerification({ to: PHONE });
    await expect(otp.verifyCode({ to: PHONE, code: "12" })).rejects.toBeInstanceOf(MalformedCodeError);
    const bad = wrongCode(code());
    const wrong = await otp.verifyCode({ to: PHONE, code: bad }).catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(InvalidCodeError);
    expect((wrong as InvalidCodeError).attemptsRemaining).toBe(1);
    await expect(otp.verifyCode({ to: PHONE, code: bad })).rejects.toBeInstanceOf(TooManyAttemptsError);
    advance(31_000);
    await otp.startVerification({ to: PHONE });
    advance(5 * 60_000);
    await expect(otp.verifyCode({ to: PHONE, code: code() })).rejects.toBeInstanceOf(CodeExpiredError);
  });

  it("every typed error is an OtpError with a stable code", async () => {
    const { otp } = setup();
    const e = await otp.verifyCode({ to: PHONE, code: "123456" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OtpError);
    expect(e).toBeInstanceOf(Error);
    expect((e as OtpError).code).toBe("no_active_challenge");
    expect((e as OtpError).name).toBe("NoActiveChallengeError");
  });
});

describe("rate limits", () => {
  it("limits sends per number across scopes, whatever the scope", async () => {
    const { otp } = setup({
      config: { resendCooldownMs: 0, limits: { sendPerSubject: { limit: 3, windowMs: 60_000 } } },
    });
    for (let i = 0; i < 3; i++) await otp.startVerification({ to: PHONE, scope: `user-${String(i)}` });
    const err = await otp.startVerification({ to: PHONE, scope: "user-9" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err).toMatchObject({ scope: "send_subject", code: "rate_limited" });
    expect((err as RateLimitedError).retryAfterMs).toBeGreaterThan(0);
  });

  it("limits sends per address across numbers", async () => {
    const { otp, sender } = setup({ config: { limits: { sendPerIp: { limit: 2, windowMs: 60_000 } } } });
    await otp.startVerification({ to: "+16045550101", ip: "203.0.113.5" });
    await otp.startVerification({ to: "+16045550102", ip: "203.0.113.5" });
    await expect(otp.startVerification({ to: "+16045550103", ip: "203.0.113.5" })).rejects.toMatchObject({
      scope: "send_ip",
    });
    await otp.startVerification({ to: "+16045550103", ip: "203.0.113.6" });
    expect(sender.sent).toHaveLength(3);
  });

  it("a refused send sends nothing and leaves the live code alone", async () => {
    const { otp, sender, advance, code } = setup({
      config: { limits: { sendPerSubject: { limit: 1, windowMs: 3_600_000 } } },
    });
    await otp.startVerification({ to: PHONE });
    advance(31_000);
    await expect(otp.startVerification({ to: PHONE })).rejects.toBeInstanceOf(RateLimitedError);
    expect(sender.sent).toHaveLength(1);
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });

  it("the window resets", async () => {
    const { otp, advance } = setup({
      config: { resendCooldownMs: 0, limits: { sendPerSubject: { limit: 1, windowMs: 60_000 } } },
    });
    await otp.startVerification({ to: PHONE });
    await expect(otp.startVerification({ to: PHONE })).rejects.toBeInstanceOf(RateLimitedError);
    advance(60_001);
    await otp.startVerification({ to: PHONE });
  });

  it("limits code submissions and reports it as a status", async () => {
    const { otp, code } = setup({ config: { limits: { verifyPerSubject: { limit: 2, windowMs: 60_000 } } } });
    await otp.startVerification({ to: PHONE });
    const bad = wrongCode(code());
    await otp.checkCode({ to: PHONE, code: bad });
    await otp.checkCode({ to: PHONE, code: bad });
    const r = await otp.checkCode({ to: PHONE, code: code() });
    expect(r).toMatchObject({ status: "rate_limited", scope: "verify_subject" });
    await expect(otp.verifyCode({ to: PHONE, code: code() })).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("a refused address limit does not spend the per-number send budget", async () => {
    const { otp } = setup({
      config: {
        resendCooldownMs: 0,
        limits: {
          sendPerIp: { limit: 1, windowMs: 60_000 },
          sendPerSubject: { limit: 1, windowMs: 60_000 },
        },
      },
    });
    await otp.startVerification({ to: "+16045550101", ip: "203.0.113.5" });
    await expect(otp.startVerification({ to: PHONE, ip: "203.0.113.5" })).rejects.toMatchObject({ scope: "send_ip" });
    await otp.startVerification({ to: PHONE, ip: "203.0.113.6" });
  });

  it("a refused address limit does not spend the per-number check budget", async () => {
    const { otp, code } = setup({
      config: {
        limits: {
          verifyPerIp: { limit: 1, windowMs: 60_000 },
          verifyPerSubject: { limit: 1, windowMs: 60_000 },
        },
      },
    });
    await otp.startVerification({ to: PHONE });
    const bad = wrongCode(code());
    expect(await otp.checkCode({ to: "+16045550199", code: bad, ip: "198.51.100.9" })).toMatchObject({
      status: "no_challenge",
    });
    expect(await otp.checkCode({ to: PHONE, code: bad, ip: "198.51.100.9" })).toMatchObject({
      status: "rate_limited",
      scope: "verify_ip",
    });
    expect((await otp.checkCode({ to: PHONE, code: code(), ip: "198.51.100.10" })).status).toBe("approved");
  });

  it("limits submissions per address", async () => {
    const { otp } = setup({ config: { limits: { verifyPerIp: { limit: 1, windowMs: 60_000 } } } });
    await otp.checkCode({ to: PHONE, code: "123456", ip: "198.51.100.1" });
    expect(await otp.checkCode({ to: "+16045550199", code: "123456", ip: "198.51.100.1" })).toMatchObject({
      status: "rate_limited",
      scope: "verify_ip",
    });
  });

  it("never gives the limiter a phone number or an address", async () => {
    const keys: string[] = [];
    const { otp } = setup({
      rateLimiter: {
        consume: (key) => {
          keys.push(key);
          return Promise.resolve({ allowed: true, retryAfterMs: 0 });
        },
      },
    });
    await otp.startVerification({ to: PHONE, ip: "203.0.113.5" });
    await otp.checkCode({ to: PHONE, code: "123456", ip: "203.0.113.5" });
    expect(keys.length).toBe(4);
    for (const k of keys) {
      expect(k).not.toContain("604");
      expect(k).not.toContain("203.0.113");
    }
  });

  it("fails closed when the limiter errors", async () => {
    const { otp, sender } = setup({ rateLimiter: { consume: () => Promise.reject(new Error("redis down")) } });
    await expect(otp.startVerification({ to: PHONE })).rejects.toThrow("redis down");
    expect(sender.sent).toHaveLength(0);
  });
});

describe("sender failures", () => {
  const failing = (error: unknown): Sender => ({
    name: "boom",
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    send: () => Promise.reject(error),
  });

  it("surfaces a typed failure, cancels the challenge and allows an immediate retry", async () => {
    const { otp, store, events } = setup({
      sender: failing(new SendFailedError({ provider: "boom", retryable: true, providerCode: "ThrottlingException" })),
    });
    const err = await otp.startVerification({ to: PHONE }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SendFailedError);
    expect(err).toMatchObject({
      retryable: true,
      provider: "boom",
      providerCode: "ThrottlingException",
      code: "send_failed",
    });
    expect(store.all()[0]?.status).toBe("send_failed");
    expect(events.at(-1)).toMatchObject({ type: "send_failed", retryable: true });
    // The failed send does not start a cooldown.
    await expect(otp.startVerification({ to: PHONE })).rejects.toBeInstanceOf(SendFailedError);
  });

  it("still reports the send failure when the store cannot record it", async () => {
    const inner = new MemoryChallengeStore();
    const store: ChallengeStore = {
      getLatest: (s) => inner.getLatest(s),
      getById: (id) => inner.getById(id),
      replacePending: (s, r) => inner.replacePending(s, r),
      incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
      transition: () => Promise.reject(new Error("db down")),
    };
    const { otp } = setup({
      store,
      sender: failing(new SendFailedError({ provider: "boom", retryable: true })),
    });
    const err = await otp.startVerification({ to: PHONE }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SendFailedError);
    expect((err as Error).message).not.toContain("db down");
    expect(inner.all()[0]?.status).toBe("pending");
  });

  it("wraps unexpected sender errors as non-retryable and keeps the cause", async () => {
    const cause = new Error("socket hang up");
    const { otp } = setup({ sender: failing(cause) });
    const err = (await otp.startVerification({ to: PHONE }).catch((e: unknown) => e)) as SendFailedError;
    expect(err).toBeInstanceOf(SendFailedError);
    expect(err.retryable).toBe(false);
    expect(err.cause).toBe(cause);
    expect(err.message).not.toContain("hang up");
  });

  it("recovers on the next try once the sender works again", async () => {
    let fail = true;
    const sent: string[] = [];
    const { otp, advance } = setup({
      sender: {
        name: "flaky",
        send: (m) => {
          if (fail) return Promise.reject(new Error("down"));
          sent.push(m.body);
          return Promise.resolve({ id: "1", provider: "flaky", delivered: true });
        },
      },
    });
    await expect(otp.startVerification({ to: PHONE })).rejects.toBeInstanceOf(SendFailedError);
    fail = false;
    advance(1);
    await otp.startVerification({ to: PHONE });
    expect(sent).toHaveLength(1);
  });
});

describe("events and hooks", () => {
  it("never include a code or a full number", async () => {
    const { otp, code, events } = setup();
    await otp.startVerification({ to: PHONE });
    const c = code();
    await otp.checkCode({ to: PHONE, code: wrongCode(c) });
    await otp.verifyCode({ to: PHONE, code: c });
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(c);
    expect(dump).not.toContain(PHONE);
    expect(dump).not.toContain("5550123");
  });

  it("a throwing hook does not break verification", async () => {
    const { otp, code } = setup({
      onEvent: () => {
        throw new Error("audit down");
      },
    });
    await otp.startVerification({ to: PHONE });
    expect((await otp.checkCode({ to: PHONE, code: code() })).status).toBe("approved");
  });
});

describe("configuration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const bad = (config: OtpConfig) => () => createOtp({ store: new MemoryChallengeStore(), config });
  it.each([
    ["short code", { codeLength: 3 }],
    ["long code", { codeLength: 11 }],
    ["fractional length", { codeLength: 6.5 }],
    ["zero attempts", { maxAttempts: 0 }],
    ["huge attempts", { maxAttempts: 21 }],
    ["tiny ttl", { ttlMs: 1000 }],
    ["huge ttl", { ttlMs: 2 * 3_600_000 }],
    ["cooldown longer than ttl", { ttlMs: 60_000, resendCooldownMs: 60_000 }],
    ["negative cooldown", { resendCooldownMs: -1 }],
    ["tiny approval window", { approvalTtlMs: 10 }],
    ["fractional ttl", { ttlMs: 60_000.5 }],
    ["fractional cooldown", { resendCooldownMs: 1.5 }],
    ["fractional approval window", { approvalTtlMs: 1000.5 }],
    ["zero limit", { limits: { sendPerIp: { limit: 0, windowMs: 1000 } } }],
    ["zero window", { limits: { verifyPerIp: { limit: 1, windowMs: 0 } } }],
    ["fractional rate window", { limits: { sendPerIp: { limit: 1, windowMs: 1.5 } } }],
    ["infinite rate window", { limits: { sendPerIp: { limit: 1, windowMs: Number.POSITIVE_INFINITY } } }],
  ])("rejects %s", (_name, config) => {
    expect(bad(config)).toThrow(ConfigurationError);
  });

  it("refuses a short secret in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => createOtp({ store: new MemoryChallengeStore(), secret: "short" })).toThrow(ConfigurationError);
    expect(() => createOtp({ store: new MemoryChallengeStore(), secret: "x".repeat(32) })).not.toThrow();
  });

  it("accepts the defaults and explicit nulls", () => {
    expect(bad({})).not.toThrow();
    expect(
      bad({ limits: { sendPerIp: null, sendPerSubject: null, verifyPerIp: null, verifyPerSubject: null } }),
    ).not.toThrow();
  });
});
