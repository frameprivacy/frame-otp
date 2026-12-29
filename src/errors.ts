/** Stable, machine-readable error codes. Match on `error.code` instead of message text. */
export type OtpErrorCode =
  | "invalid_phone"
  | "malformed_code"
  | "invalid_code"
  | "code_expired"
  | "too_many_attempts"
  | "no_active_challenge"
  | "rate_limited"
  | "resend_cooldown"
  | "send_failed"
  | "configuration";

/**
 * Base class of every error this package throws on purpose. Messages are safe to log: they never contain a code, a full
 * phone number or a credential.
 */
export class OtpError extends Error {
  readonly code: OtpErrorCode;

  constructor(code: OtpErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export type InvalidPhoneReason =
  "empty" | "format" | "length" | "invalid_number" | "premium_rate" | "toll_free" | "region_not_allowed";

/** The phone number could not be turned into an allowed E.164 number. */
export class InvalidPhoneError extends OtpError {
  readonly reason: InvalidPhoneReason;

  constructor(reason: InvalidPhoneReason) {
    super("invalid_phone", `Invalid phone number (${reason})`);
    this.reason = reason;
  }
}

/** The submitted code is not made of the expected number of digits. No attempt is consumed. */
export class MalformedCodeError extends OtpError {
  constructor() {
    super("malformed_code", "The code must be made of digits only and have the expected length");
  }
}

/** The code is well formed but wrong. */
export class InvalidCodeError extends OtpError {
  /** Wrong guesses left before the challenge locks. */
  readonly attemptsRemaining: number;

  constructor(attemptsRemaining: number) {
    super("invalid_code", "The code does not match");
    this.attemptsRemaining = attemptsRemaining;
  }
}

/** The code, or the window to finalize an approved check, ran out. */
export class CodeExpiredError extends OtpError {
  constructor() {
    super("code_expired", "The code has expired");
  }
}

/** Too many wrong guesses: this challenge is dead and a new code must be sent. */
export class TooManyAttemptsError extends OtpError {
  constructor() {
    super("too_many_attempts", "Too many incorrect attempts");
  }
}

/** There is no pending challenge to check: none was sent, it was replaced, or it was already used. */
export class NoActiveChallengeError extends OtpError {
  constructor() {
    super("no_active_challenge", "There is no active verification for this number");
  }
}

export type RateLimitScope = "send_subject" | "send_ip" | "verify_subject" | "verify_ip";

/** A rate limit refused the request. Nothing was sent. */
export class RateLimitedError extends OtpError {
  readonly scope: RateLimitScope;
  /** Milliseconds until the limiter is expected to allow another try. */
  readonly retryAfterMs: number;

  constructor(scope: RateLimitScope, retryAfterMs: number) {
    super("rate_limited", `Rate limited (${scope})`);
    this.scope = scope;
    this.retryAfterMs = retryAfterMs;
  }
}

/** A code was sent too recently; wait before asking for another. */
export class ResendCooldownError extends OtpError {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super("resend_cooldown", "A code was sent recently. Wait before requesting another");
    this.retryAfterMs = retryAfterMs;
  }
}

/** The sender could not deliver the message. The challenge is marked `send_failed`, so the user can ask again. */
export class SendFailedError extends OtpError {
  /** True when trying again later may succeed (throttling, outage). False for rejected numbers or bad credentials. */
  readonly retryable: boolean;
  readonly provider: string;
  /** The provider's own error name or code, when it gave one. */
  readonly providerCode: string | undefined;

  constructor(options: { provider: string; retryable: boolean; providerCode?: string; cause?: unknown }) {
    super("send_failed", `Could not send the message through ${options.provider}`, { cause: options.cause });
    this.provider = options.provider;
    this.retryable = options.retryable;
    this.providerCode = options.providerCode;
  }
}

/** The library was set up with options that cannot work. Thrown at construction time. */
export class ConfigurationError extends OtpError {
  constructor(message: string) {
    super("configuration", message);
  }
}
