import {
  constantTimeEqual,
  generateCode,
  generateId,
  generateSalt,
  hashCode,
  keyedHash,
  normalizeCode,
} from "./crypto.js";
import {
  CodeExpiredError,
  ConfigurationError,
  InvalidCodeError,
  MalformedCodeError,
  NoActiveChallengeError,
  RateLimitedError,
  ResendCooldownError,
  SendFailedError,
  TooManyAttemptsError,
  type RateLimitScope,
} from "./errors.js";
import { MemoryRateLimiter } from "./memory.js";
import { createNoopSender } from "./senders/dev.js";
import { assertPhoneOptions, maskPhone, parsePhone, type PhoneOptions } from "./phone.js";
import type {
  ChallengeRecord,
  ChallengeStore,
  OtpEvent,
  RateLimiter,
  RateLimitRule,
  Sender,
  SubjectRef,
} from "./types.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Every tunable, with the defaults used when a field is left out. A limit set to `null` is switched off. */
export interface OtpConfig {
  /** Digits in a code, 4 to 10. Default 6. */
  codeLength?: number;
  /** How long a code can be entered. Default 5 minutes. */
  ttlMs?: number;
  /** Wrong guesses before the challenge locks. Default 5. */
  maxAttempts?: number;
  /** Minimum time between two sends to the same number. Default 30 seconds. */
  resendCooldownMs?: number;
  /** How long an approved check waits for {@link Otp.markVerified}. Default 5 minutes. */
  approvalTtlMs?: number;
  limits?: {
    /** Sends per phone number, across all scopes. Default 5 per hour. */
    sendPerSubject?: RateLimitRule | null;
    /** Sends per client address. Default 20 per hour. */
    sendPerIp?: RateLimitRule | null;
    /** Code submissions per phone number. Default 15 per 10 minutes. */
    verifyPerSubject?: RateLimitRule | null;
    /** Code submissions per client address. Default 60 per 10 minutes. */
    verifyPerIp?: RateLimitRule | null;
  };
}

export interface OtpOptions {
  /** Where challenges are kept. */
  store: ChallengeStore;
  /** How texts are delivered. Default: the no-op sender, which delivers nothing. */
  sender?: Sender;
  /** Default: an in-memory limiter, which only holds inside one process. */
  rateLimiter?: RateLimiter;
  /**
   * Server-side key mixed into every hash. Keep it out of the database, so that a leaked table of six-digit codes cannot
   * be brute-forced offline. Required, and at least 32 characters, when `NODE_ENV` is `production`.
   */
  secret?: string;
  config?: OtpConfig;
  phone?: PhoneOptions;
  /** Name shown in the default message. Default `"Verification"`. */
  brand?: string;
  /** Builds the text. Default: `"<brand> code: 123456. It expires in 5 minutes. Never share it."` */
  message?: (context: { code: string; ttlMinutes: number; brand: string }) => string;
  /** Called for notable events. Payloads hold a masked number and ids only. Errors thrown here are ignored. */
  onEvent?: (event: OtpEvent) => void;
  /** Milliseconds since the epoch. Injectable for tests. */
  clock?: () => number;
  /** Integer in `[0, max)`. Injectable for tests. Default `crypto.randomInt`. */
  random?: (maxExclusive: number) => number;
}

export interface StartInput {
  /** The phone number, as typed. */
  to: string;
  /** Optional namespace, for example the user or identifier the number belongs to. Bound into the code hash. */
  scope?: string;
  /** The client address, for per-address rate limits. */
  ip?: string;
}

export interface StartResult {
  readonly challengeId: string;
  /** The normalized number the code went to. */
  readonly to: string;
  readonly maskedTo: string;
  readonly expiresAt: number;
  /** Earliest time another code can be requested. */
  readonly resendAvailableAt: number;
  /** False when the sender delivered nothing (the default no-op sender, the dev log sender). */
  readonly delivered: boolean;
  readonly provider: string;
  readonly messageId: string;
}

export interface CheckInput {
  to: string;
  code: string;
  scope?: string;
  ip?: string;
}

/** What {@link Otp.checkCode} reports. Expected failures are values, not exceptions. */
export type CheckResult =
  | { status: "approved"; challengeId: string; to: string }
  | { status: "invalid_code"; challengeId: string; attemptsRemaining: number }
  | { status: "malformed_code" }
  | { status: "expired" }
  | { status: "locked" }
  | { status: "no_challenge" }
  | { status: "rate_limited"; scope: RateLimitScope; retryAfterMs: number };

export interface Verification {
  readonly challengeId: string;
  readonly verifiedAt: number;
}

interface Resolved {
  codeLength: number;
  ttlMs: number;
  maxAttempts: number;
  resendCooldownMs: number;
  approvalTtlMs: number;
  sendPerSubject: RateLimitRule | null;
  sendPerIp: RateLimitRule | null;
  verifyPerSubject: RateLimitRule | null;
  verifyPerIp: RateLimitRule | null;
}

function resolve(config: OtpConfig = {}): Resolved {
  const r: Resolved = {
    codeLength: config.codeLength ?? 6,
    ttlMs: config.ttlMs ?? 5 * MINUTE,
    maxAttempts: config.maxAttempts ?? 5,
    resendCooldownMs: config.resendCooldownMs ?? 30_000,
    approvalTtlMs: config.approvalTtlMs ?? 5 * MINUTE,
    sendPerSubject:
      config.limits?.sendPerSubject === undefined ? { limit: 5, windowMs: HOUR } : config.limits.sendPerSubject,
    sendPerIp: config.limits?.sendPerIp === undefined ? { limit: 20, windowMs: HOUR } : config.limits.sendPerIp,
    verifyPerSubject:
      config.limits?.verifyPerSubject === undefined
        ? { limit: 15, windowMs: 10 * MINUTE }
        : config.limits.verifyPerSubject,
    verifyPerIp:
      config.limits?.verifyPerIp === undefined ? { limit: 60, windowMs: 10 * MINUTE } : config.limits.verifyPerIp,
  };
  const bad = (why: string): never => {
    throw new ConfigurationError(why);
  };
  if (!Number.isInteger(r.codeLength) || r.codeLength < 4 || r.codeLength > 10)
    bad("codeLength must be an integer from 4 to 10");
  if (!Number.isInteger(r.maxAttempts) || r.maxAttempts < 1 || r.maxAttempts > 20)
    bad("maxAttempts must be an integer from 1 to 20");
  if (!(r.ttlMs >= 10_000 && r.ttlMs <= HOUR)) bad("ttlMs must be between 10 seconds and 1 hour");
  if (!(r.resendCooldownMs >= 0 && r.resendCooldownMs < r.ttlMs))
    bad("resendCooldownMs must be at least 0 and shorter than ttlMs");
  if (!(r.approvalTtlMs >= 1000 && r.approvalTtlMs <= HOUR)) bad("approvalTtlMs must be between 1 second and 1 hour");
  for (const rule of [r.sendPerSubject, r.sendPerIp, r.verifyPerSubject, r.verifyPerIp])
    if (rule && !(Number.isInteger(rule.limit) && rule.limit > 0 && rule.windowMs > 0))
      bad("rate limit rules need a positive integer limit and windowMs");
  return r;
}

const defaultMessage = (c: { code: string; ttlMinutes: number; brand: string }): string =>
  `${c.brand} code: ${c.code}. It expires in ${String(c.ttlMinutes)} minutes. Never share it.`;

/** The verification service. Build one with {@link createOtp}. */
export interface Otp {
  /**
   * Sends a new code to a phone number, replacing any code still pending for it.
   * @throws {InvalidPhoneError} {@link ResendCooldownError} {@link RateLimitedError} {@link SendFailedError}
   */
  startVerification(input: StartInput): Promise<StartResult>;
  /**
   * Checks a submitted code. A correct code is consumed on the spot (a second submission fails) and the challenge moves
   * to `approved`. Finish with {@link Otp.markVerified} once your own records are updated.
   * @throws {InvalidPhoneError} when the number cannot be read. Every other outcome is in the returned status.
   */
  checkCode(input: CheckInput): Promise<CheckResult>;
  /**
   * Finalizes an approved check. Call it after saving the fact that the number is verified, so a failed save can be retried
   * without asking the user for another code. Works once per challenge.
   * @throws {NoActiveChallengeError} {@link CodeExpiredError}
   */
  markVerified(input: { challengeId: string }): Promise<Verification>;
  /** {@link Otp.checkCode} then {@link Otp.markVerified}, throwing a typed error for every failure. */
  verifyCode(input: CheckInput): Promise<Verification>;
}

const rejectNul = (value: string | undefined, field: string): void => {
  if (value?.includes("\0")) throw new ConfigurationError(`${field} must not contain a NUL character`);
};

function isDigitCode(code: string, length: number): boolean {
  if (code.length !== length) return false;
  for (let i = 0; i < length; i++) {
    const c = code.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/** Builds the verification service. Throws {@link ConfigurationError} for options that cannot work. */
export function createOtp(options: OtpOptions): Otp {
  assertPhoneOptions(options.phone);
  const cfg = resolve(options.config);
  const secret = options.secret ?? "";
  if (secret.length < 32 && process.env.NODE_ENV === "production")
    throw new ConfigurationError("secret must be at least 32 characters when NODE_ENV is production");
  const sender = options.sender ?? createNoopSender();
  const clock = options.clock ?? Date.now;
  const limiter = options.rateLimiter ?? new MemoryRateLimiter(clock);
  const brand = options.brand ?? "Verification";
  const compose = options.message ?? defaultMessage;
  const { store } = options;
  const emit = (event: OtpEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // A broken audit hook must never break verification.
    }
  };

  const subjectOf = (e164: string, scope: string | undefined): SubjectRef => ({
    scope: scope ?? null,
    subjectKey: keyedHash(secret, "subject", e164),
  });

  /** Consumes every rule so each bucket counts the attempt, then reports the worst refusal. */
  async function limit(
    checks: readonly { scope: RateLimitScope; key: string; rule: RateLimitRule | null }[],
  ): Promise<{ scope: RateLimitScope; retryAfterMs: number } | null> {
    const active: { scope: RateLimitScope; key: string; rule: RateLimitRule }[] = [];
    for (const c of checks) if (c.rule !== null) active.push({ scope: c.scope, key: c.key, rule: c.rule });
    const verdicts = await Promise.all(active.map((c) => limiter.consume(c.key, c.rule)));
    let worst: { scope: RateLimitScope; retryAfterMs: number } | null = null;
    for (let i = 0; i < verdicts.length; i++) {
      const v = verdicts[i];
      const c = active[i];
      if (v && !v.allowed && c && (!worst || v.retryAfterMs > worst.retryAfterMs))
        worst = { scope: c.scope, retryAfterMs: v.retryAfterMs };
    }
    return worst;
  }

  const rlKeys = (kind: "send" | "verify", e164: string, ip: string | undefined) => ({
    subject: keyedHash(secret, `rl:${kind}:subject`, e164),
    ip: ip === undefined ? null : keyedHash(secret, `rl:${kind}:ip`, ip),
  });

  async function startVerification(input: StartInput): Promise<StartResult> {
    rejectNul(input.scope, "scope");
    rejectNul(input.ip, "ip");
    const { e164 } = parsePhone(input.to, options.phone);
    const maskedTo = maskPhone(e164);
    const now = clock();
    const ref = subjectOf(e164, input.scope);

    const latest = await store.getLatest(ref);
    if (latest && latest.status !== "send_failed") {
      const wait = latest.createdAt + cfg.resendCooldownMs - now;
      if (wait > 0) throw new ResendCooldownError(wait);
    }

    const keys = rlKeys("send", e164, input.ip);
    const refused = await limit([
      { scope: "send_subject", key: keys.subject, rule: cfg.sendPerSubject },
      { scope: "send_ip", key: keys.ip ?? "", rule: keys.ip === null ? null : cfg.sendPerIp },
    ]);
    if (refused) throw new RateLimitedError(refused.scope, refused.retryAfterMs);

    const code = generateCode(cfg.codeLength, options.random);
    const salt = generateSalt();
    const id = generateId();
    const record: ChallengeRecord = {
      id,
      scope: ref.scope,
      subjectKey: ref.subjectKey,
      salt,
      codeHash: hashCode(secret, { id, scope: ref.scope, salt }, code),
      status: "pending",
      attempts: 0,
      maxAttempts: cfg.maxAttempts,
      createdAt: now,
      expiresAt: now + cfg.ttlMs,
      updatedAt: now,
    };
    await store.replacePending(ref, record);

    let receipt;
    try {
      receipt = await sender.send({
        to: e164,
        body: compose({ code, ttlMinutes: Math.max(1, Math.round(cfg.ttlMs / MINUTE)), brand }),
      });
    } catch (cause) {
      const failure =
        cause instanceof SendFailedError
          ? cause
          : new SendFailedError({ provider: sender.name, retryable: false, cause });
      try {
        await store.transition(id, "pending", "send_failed", clock());
      } catch {
        // The text was not sent. A failed status write must not hide that, or the caller cannot tell the send failed.
      }
      emit({
        type: "send_failed",
        challengeId: id,
        maskedTo,
        provider: failure.provider,
        retryable: failure.retryable,
      });
      throw failure;
    }
    emit({ type: "code_sent", challengeId: id, maskedTo, provider: receipt.provider, delivered: receipt.delivered });
    return {
      challengeId: id,
      to: e164,
      maskedTo,
      expiresAt: record.expiresAt,
      resendAvailableAt: now + cfg.resendCooldownMs,
      delivered: receipt.delivered,
      provider: receipt.provider,
      messageId: receipt.id,
    };
  }

  async function checkCode(input: CheckInput): Promise<CheckResult> {
    rejectNul(input.scope, "scope");
    rejectNul(input.ip, "ip");
    const { e164 } = parsePhone(input.to, options.phone);
    const maskedTo = maskPhone(e164);
    const ref = subjectOf(e164, input.scope);

    const keys = rlKeys("verify", e164, input.ip);
    const refused = await limit([
      { scope: "verify_subject", key: keys.subject, rule: cfg.verifyPerSubject },
      { scope: "verify_ip", key: keys.ip ?? "", rule: keys.ip === null ? null : cfg.verifyPerIp },
    ]);
    if (refused) return { status: "rate_limited", ...refused };

    const code = normalizeCode(input.code);
    if (!isDigitCode(code, cfg.codeLength)) return { status: "malformed_code" };

    const challenge = await store.getLatest(ref);
    if (!challenge) return { status: "no_challenge" };
    if (challenge.scope !== ref.scope) return { status: "no_challenge" };
    // An empty subject key means the store looks challenges up by scope alone. A stored key must be this number.
    if (challenge.subjectKey !== "" && challenge.subjectKey !== ref.subjectKey) return { status: "no_challenge" };
    if (challenge.status === "locked") return { status: "locked" };
    if (challenge.status === "expired") return { status: "expired" };
    if (challenge.status !== "pending") return { status: "no_challenge" };

    if (clock() >= challenge.expiresAt) {
      await store.transition(challenge.id, "pending", "expired", clock());
      return { status: "expired" };
    }

    // The guess is counted before it is compared, so parallel guesses cannot exceed maxAttempts.
    const counted = await store.incrementAttempts(challenge.id, clock());
    if (!counted) return { status: "no_challenge" };
    // The budget is already spent. The guess that spent it locks the challenge; if that guess is still in flight (or
    // crashed), this one is refused without changing state, so a correct code racing the last guess is not pre-empted.
    if (!counted.counted) return { status: "locked" };
    const rec = counted.record;

    if (constantTimeEqual(hashCode(secret, rec, code), rec.codeHash)) {
      // Only one of several parallel submissions of the right code wins this compare-and-set.
      if (!(await store.transition(rec.id, "pending", "approved", clock()))) return { status: "no_challenge" };
      emit({ type: "code_approved", challengeId: rec.id, maskedTo });
      return { status: "approved", challengeId: rec.id, to: e164 };
    }

    const attemptsRemaining = Math.max(0, rec.maxAttempts - rec.attempts);
    if (attemptsRemaining === 0) {
      await store.transition(rec.id, "pending", "locked", clock());
      emit({ type: "challenge_locked", challengeId: rec.id, maskedTo });
      return { status: "locked" };
    }
    emit({ type: "code_rejected", challengeId: rec.id, maskedTo, attemptsRemaining });
    return { status: "invalid_code", challengeId: rec.id, attemptsRemaining };
  }

  async function markVerified(input: { challengeId: string }): Promise<Verification> {
    const rec = await store.getById(input.challengeId);
    if (rec?.status !== "approved") throw new NoActiveChallengeError();
    const now = clock();
    if (now - rec.updatedAt > cfg.approvalTtlMs) {
      const moved = await store.transition(rec.id, "approved", "expired", now);
      if (!moved) {
        const again = await store.getById(input.challengeId);
        if (again?.status === "verified") throw new NoActiveChallengeError();
      }
      throw new CodeExpiredError();
    }
    if (!(await store.transition(rec.id, "approved", "verified", now))) throw new NoActiveChallengeError();
    emit({ type: "verified", challengeId: rec.id, maskedTo: "" });
    return { challengeId: rec.id, verifiedAt: now };
  }

  async function verifyCode(input: CheckInput): Promise<Verification> {
    const r = await checkCode(input);
    switch (r.status) {
      case "approved":
        return markVerified({ challengeId: r.challengeId });
      case "invalid_code":
        throw new InvalidCodeError(r.attemptsRemaining);
      case "malformed_code":
        throw new MalformedCodeError();
      case "expired":
        throw new CodeExpiredError();
      case "locked":
        throw new TooManyAttemptsError();
      case "no_challenge":
        throw new NoActiveChallengeError();
      case "rate_limited":
        throw new RateLimitedError(r.scope, r.retryAfterMs);
    }
  }

  return { startVerification, checkCode, markVerified, verifyCode };
}
