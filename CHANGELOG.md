# Changelog

All notable changes to this project are documented here. The project follows semantic versioning.

## 0.1.0 - 2026-12-07

First release.

### Added

- OTP core: `createOtp` with `startVerification`, `checkCode`, `markVerified` and a throwing `verifyCode` helper.
- Salted, keyed code hashes bound to the challenge, constant-time comparison, resend cooldown, attempt lockout, expiry
  and per-number and per-address rate limits on both sending and checking.
- Attempts are counted before the comparison, and a correct code is consumed with a compare-and-set, so parallel guesses
  and parallel submissions are safe.
- E.164 parsing and validation for +1 numbers (US and Canada by default, premium-rate, toll-free and Caribbean area
  codes refused), explicit opt-in for other countries, and number masking for logs.
- Typed error classes with stable `code` values.
- Injectable `ChallengeStore`, `RateLimiter` and `Sender` interfaces. Reference in-memory store, limiter and sender.
- Senders: a no-op default that delivers nothing, a development log sender, and an AWS End User Messaging SMS adapter
  (`@frame-labs/otp/aws`, optional peer dependency `@aws-sdk/client-pinpoint-sms-voice-v2`).
- ESM and CommonJS builds with type declarations.
