# Changelog

All notable changes to this project are documented here. The project follows semantic versioning.

## 0.1.2 - 2026-12-15

### Fixed

- A refused per-address rate limit no longer spends the per-number allowance. Address limits are counted first, and the first refusal stops the check.
- The in-memory rate limiter no longer drops a live window when a later call passes a shorter `windowMs`. The window keeps the duration it started with until it expires.
- An empty `scope` is the same as omitting it. A challenge stored with an empty scope, including one written by 0.1.1, still matches.
- `markVerified` treats the approval window as elapsed at exactly `approvalTtlMs`, matching the way a code expires at exactly `ttlMs`.
- The default text says "1 minute" for a 60 second code, and names seconds when the code lives for less than a minute. It no longer says "1 minutes" or claims a full minute for a shorter code.
- Phone numbers accept a unicode minus, a soft hyphen, and invisible format marks, the same characters a pasted code already ignored. Codes also ignore zero-width and bidi marks.
- Canadian area codes 273 (Quebec), 568 (Alberta), and 851 (Nova Scotia and Prince Edward Island) are classified as Canada. They are assigned overlays and were previously treated as US numbers.
- `timeToLiveSeconds` must be an integer from 5 to 259200, the range AWS accepts. Values outside that range used to be sent and then fail at AWS.
- `originationIdentity` is trimmed. Surrounding whitespace used to be forwarded to AWS.
- `ttlMs`, `resendCooldownMs`, `approvalTtlMs`, and rate-limit `windowMs` must be integers. A fractional window used to be accepted even though the error text already required an integer.
- A code check uses one timestamp for the expiry decision and the attempt, so the two cannot disagree.

### Added

- `createOtp` passes `expiresInMs` on the outbound message. The AWS sender uses it as `TimeToLive` when `timeToLiveSeconds` is not set, clamped to the 5 second minimum and the 72 hour maximum. A direct `send` that omits `expiresInMs` still leaves AWS on its default.

### Compatibility

Code hashes stay HMAC-SHA256 of the salt, the challenge id, the scope, and the code. The salt is still 16 bytes and the hash is still 32 bytes, so a column that packs those raw bytes (48 bytes, salt first) still reads. Challenge ids are still UUIDs. An empty `subjectKey` still means the store looks challenges up by scope alone.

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
