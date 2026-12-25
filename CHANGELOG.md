# Changelog

All notable changes to this project are documented here. The project follows semantic versioning.

## Unreleased

### Changed

- Phone parsing, code normalization, HMAC hashing, and the in-memory challenge store do less repeated work on the verification hot path. Hash outputs, constant-time comparison, and store behavior stay the same.

## 0.1.1 - 2026-12-09

### Fixed

- The in-memory rate limiter no longer drops a long window while it sweeps a short one. Past 50,000 keys, a short window used to reset a longer limit early.
- A sender failure is still reported as `SendFailedError` when the store cannot mark the challenge `send_failed`.
- `scope` and `ip` are rejected when they contain a NUL character, so they cannot shift a boundary inside a keyed hash.
- Non-geographic +1 numbers (personal, carrier, government, and Canadian service codes, plus reserved toll-free codes) are rejected instead of being treated as US mobiles.
- Canadian area codes 428, 753, and 942 are classified as Canada.
- A code with a unicode dash in it is accepted the same way as one with an ASCII dash.
- `markVerified` reports `NoActiveChallengeError` when the approval window has passed but the challenge was already verified.
- When a store returns a non-empty `subjectKey`, it must be the number being checked. An empty `subjectKey` still means the store looks challenges up by `scope` alone.
- `random` must return a single digit. `maxPriceUsd` must be a decimal number of dollars. `timeToLiveSeconds` must be a positive integer. HTTP 408 and 429 from AWS are retryable.
- In production (`NODE_ENV=production`), `secret` must be at least 32 characters. A shorter key would leave a leaked table of six-digit codes open to offline guessing.

### Compatibility

Code hashes stay HMAC-SHA256 of the salt, the challenge id, the scope, and the code. The salt is still 16 bytes and the hash is still 32 bytes, so a column that packs those raw bytes (48 bytes, salt first) still reads. Challenge ids are still UUIDs.

### Changed

- `publishConfig` points at `https://registry.frameprivacy.com` with `"access": "restricted"`. This package is not published to the public npm registry.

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
