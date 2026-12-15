/** Lifecycle of one challenge. `approved` is the short window between a correct code and {@link Otp.markVerified}. */
export type ChallengeStatus = "pending" | "approved" | "verified" | "locked" | "expired" | "cancelled" | "send_failed";

/**
 * One issued code, in a shape that maps onto a database row. Timestamps are milliseconds since the epoch. The code
 * itself is never part of a record: only a salted, keyed hash.
 */
export interface ChallengeRecord {
  readonly id: string;
  /** Optional namespace chosen by the caller (a user id, an identifier id). Part of what the code is bound to. */
  readonly scope: string | null;
  /**
   * Keyed hash of the normalized phone number, for looking challenges up. The number itself is not stored by the library.
   * The code hash does not depend on it, so a store that already finds challenges by `scope` alone may leave it empty.
   */
  readonly subjectKey: string;
  /** Base64url random salt, unique per challenge. */
  readonly salt: string;
  /** Base64url keyed hash of the code, bound to the challenge id, the scope and the salt. */
  readonly codeHash: string;
  readonly status: ChallengeStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** When `status` last changed. Starts the approval window once a code is accepted. */
  readonly updatedAt: number;
}

/** Selects the challenges of one phone number inside one scope. */
export interface SubjectRef {
  readonly scope: string | null;
  readonly subjectKey: string;
}

/**
 * Where challenges live. Implement it over any database or key-value store.
 *
 * Every method that changes a record must be atomic. The two that matter for security are
 * {@link ChallengeStore.incrementAttempts} and {@link ChallengeStore.transition}: they are what make parallel guesses
 * and parallel submissions of a correct code safe.
 */
export interface ChallengeStore {
  /** The most recently created challenge of any status, or `null`. */
  getLatest(subject: SubjectRef): Promise<ChallengeRecord | null>;
  getById(id: string): Promise<ChallengeRecord | null>;
  /** In one step: mark every pending challenge of this subject `cancelled` and insert `record` (status `pending`). */
  replacePending(subject: SubjectRef, record: ChallengeRecord): Promise<void>;
  /**
   * Counts one guess against a challenge, only if it is still `pending`. Returns `null` when it is not pending. When
   * `attempts` already equals `maxAttempts` it must not go higher: return the record with `counted: false`.
   */
  incrementAttempts(id: string, now: number): Promise<{ record: ChallengeRecord; counted: boolean } | null>;
  /** Compare-and-set: move `id` from `from` to `to` and set `updatedAt`. Returns `false` if it was not in `from`. */
  transition(id: string, from: ChallengeStatus, to: ChallengeStatus, now: number): Promise<boolean>;
}

export interface RateLimitRule {
  readonly limit: number;
  readonly windowMs: number;
}

export interface RateLimitVerdict {
  readonly allowed: boolean;
  /** Milliseconds until a refused caller may try again. 0 when allowed. */
  readonly retryAfterMs: number;
}

/**
 * Counts one hit against `key`. Keys are opaque, already hashed strings, so a limiter's storage never holds phone
 * numbers or addresses. Put a fixed-window store (Redis, Postgres) behind this for multi-instance deployments.
 */
export interface RateLimiter {
  consume(key: string, rule: RateLimitRule): Promise<RateLimitVerdict>;
}

export interface SmsMessage {
  /** E.164 destination. */
  readonly to: string;
  readonly body: string;
  /**
   * Milliseconds until the code expires. `createOtp` sets this. Senders may stop delivery after it.
   * Callers that do not know a lifetime omit it.
   */
  readonly expiresInMs?: number;
}

export interface SendReceipt {
  /** The provider's message id, or a placeholder for senders that do not send. */
  readonly id: string;
  readonly provider: string;
  /** False for senders that deliver nothing (the no-op sender). */
  readonly delivered: boolean;
}

/**
 * Delivers one text message. Implementations throw {@link SendFailedError}; anything else they throw is wrapped as a
 * non-retryable send failure.
 */
export interface Sender {
  readonly name: string;
  send(message: SmsMessage): Promise<SendReceipt>;
}

/** Audit hook payloads. They carry a masked number and ids, never a code or a full number. */
export type OtpEvent =
  | { type: "code_sent"; challengeId: string; maskedTo: string; provider: string; delivered: boolean }
  | { type: "send_failed"; challengeId: string; maskedTo: string; provider: string; retryable: boolean }
  | { type: "code_approved"; challengeId: string; maskedTo: string }
  | { type: "code_rejected"; challengeId: string; maskedTo: string; attemptsRemaining: number }
  | { type: "challenge_locked"; challengeId: string; maskedTo: string }
  | { type: "verified"; challengeId: string; maskedTo: string };
