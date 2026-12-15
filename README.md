# otp

[![CI](https://github.com/frameprivacy/frame-otp/actions/workflows/ci.yml/badge.svg)](https://github.com/frameprivacy/frame-otp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**One-time code verification for phone numbers, with the storage and the SMS provider left to you.**

`@frame-labs/otp` owns everything that has to be right and nothing that has to be yours: code generation, hashing,
expiry, resend cooldown, attempt lockout, rate limiting and E.164 validation. Delivery goes through a `Sender`, and
challenges live in a `ChallengeStore`, both interfaces you can implement over any provider or database. An AWS End User
Messaging SMS sender and in-memory test doubles are included.

- **Safe by construction.** Codes are never stored: only a salted, keyed HMAC bound to the challenge. Comparison is
  constant time. Guesses are counted _before_ they are compared, and a correct code is consumed with a compare-and-set,
  so parallel guesses and double submissions cannot beat the limits.
- **Typed.** Strict TypeScript, no `any`, every error a class with a stable `code`.
- **Small.** No runtime dependencies. The AWS adapter is a separate entry point with an optional peer dependency, so
  importing the core never loads the AWS SDK.
- **Honest defaults.** The default sender delivers nothing and reports `delivered: false`. Only US and Canadian numbers
  are accepted until you allow more.

## Install

`@frame-labs/otp` is published to the private registry at `https://registry.frameprivacy.com`, not to the public npm
registry. Point the `@frame-labs` scope at that registry in the project `.npmrc`, and supply a token from the
environment:

```
@frame-labs:registry=https://registry.frameprivacy.com
//registry.frameprivacy.com/:_authToken=${NPM_TOKEN}
```

```sh
npm install @frame-labs/otp
```

The AWS adapter is a separate entry point. Install its peer dependency only if you use it:

```sh
npm install @aws-sdk/client-pinpoint-sms-voice-v2
```

Requires Node.js 22 or newer. Ships ESM and CommonJS builds with types.

```ts
import { createOtp, parsePhone, type Sender } from "@frame-labs/otp";
import { createAwsSmsSender } from "@frame-labs/otp/aws";
```

## Quick start

```ts
import { createOtp, MemoryChallengeStore } from "@frame-labs/otp";
import { createAwsSmsSender } from "@frame-labs/otp/aws";

const otp = createOtp({
  store: new MemoryChallengeStore(), // use your own store in production, see docs/STORES.md
  secret: process.env.OTP_SECRET, // 32+ characters in production; keep it out of the database
  brand: "Frame",
  sender: createAwsSmsSender({
    region: "us-east-1",
    originationIdentity: process.env.SMS_ORIGINATION_IDENTITY!, // phone-... id, pool-... id or number
  }),
});

// 1. Send a code. Throws a typed error if the number is bad, throttled or the text could not be sent.
const sent = await otp.startVerification({ to: "(604) 555-0123", scope: userId, ip: clientIp });
// sent.to === "+16045550123", sent.expiresAt, sent.resendAvailableAt, sent.delivered

// 2. Check what the user typed. Expected failures come back as values, not exceptions.
const result = await otp.checkCode({ to: "+16045550123", code: "123 456", scope: userId, ip: clientIp });
switch (result.status) {
  case "approved": {
    await saveNumberAsVerified(userId, result.to); // your database
    await otp.markVerified({ challengeId: result.challengeId }); // finalize, once your save succeeded
    break;
  }
  case "invalid_code": // result.attemptsRemaining
  case "malformed_code":
  case "expired":
  case "locked":
  case "no_challenge":
  case "rate_limited": // result.retryAfterMs
    break;
}
```

Prefer exceptions? `verifyCode` does check and finalize in one call and throws a typed error for every failure:

```ts
try {
  const { verifiedAt } = await otp.verifyCode({ to, code, scope: userId });
} catch (e) {
  if (e instanceof InvalidCodeError) show(`${String(e.attemptsRemaining)} tries left`);
  else if (e instanceof TooManyAttemptsError) show("Send a new code");
  else throw e;
}
```

## How a verification flows

```
startVerification            checkCode                         markVerified
 parse number                 rate limit (number, address)      pending -> approved only
 cooldown? rate limit?        malformed? (no attempt used)      approval window not passed
 code + salt, hash it         expired? -> expired               approved -> verified (once)
 store (cancels old pending)  count the attempt (atomic)
 send; failure -> send_failed compare in constant time
                              match: pending -> approved (CAS)
                              miss:  attempts left, or locked
```

`checkCode` consumes a correct code immediately (it cannot be replayed) and moves the challenge to `approved`.
`markVerified` is the second, explicit step: call it after you have recorded the verified number in your own database.
If your write fails you can retry `markVerified` for `approvalTtlMs` (default 5 minutes) without asking the user for a
new code. Use `verifyCode` when you do not need that two-step shape.

## API reference

### `createOtp(options): Otp`

| Option        | Type                                      | Default                                                            | Notes                                                                                                                       |
| ------------- | ----------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `store`       | `ChallengeStore`                          | required                                                           | Where challenges live. See [docs/STORES.md](docs/STORES.md).                                                                |
| `sender`      | `Sender`                                  | no-op sender                                                       | Delivers nothing, reports `delivered: false`.                                                                               |
| `rateLimiter` | `RateLimiter`                             | in-memory                                                          | Per process only. Inject a shared one for several instances.                                                                |
| `secret`      | `string`                                  | `""`                                                               | Mixed into every hash. Keep it outside the database. Required, and at least 32 characters, when `NODE_ENV` is `production`. |
| `config`      | `OtpConfig`                               | see below                                                          |                                                                                                                             |
| `phone`       | `PhoneOptions`                            | US and Canada                                                      | Parsing and allowed destinations.                                                                                           |
| `brand`       | `string`                                  | `"Verification"`                                                   | Used by the default message.                                                                                                |
| `message`     | `({ code, ttlMinutes, brand }) => string` | `"<brand> code: 123456. It expires in 5 minutes. Never share it."` | Build localized text here. The default text names the real lifetime.                                                        |
| `onEvent`     | `(event: OtpEvent) => void`               | none                                                               | Audit hook. Masked number and ids only. A throwing hook is ignored.                                                         |
| `clock`       | `() => number`                            | `Date.now`                                                         | Milliseconds. For tests.                                                                                                    |
| `random`      | `(maxExclusive: number) => number`        | `crypto.randomInt`                                                 | For tests.                                                                                                                  |

Throws `ConfigurationError` at construction for settings that cannot work.

### `otp.startVerification({ to, scope?, ip? }): Promise<StartResult>`

Sends a new code and cancels any code still pending for that number and scope. Returns
`{ challengeId, to, maskedTo, expiresAt, resendAvailableAt, delivered, provider, messageId }`.

Throws `InvalidPhoneError`, `ResendCooldownError`, `RateLimitedError`, `SendFailedError`. A refused request never touches
the live code. A failed send marks the new challenge `send_failed` and does not start a cooldown, so the user can retry
at once. An address limit that refuses the send does not also use up the per-number allowance.

`scope` is an optional namespace (a user id, an identifier id). An empty string is the same as leaving it out. It is
part of what the code is bound to: a code issued for scope A cannot be checked in scope B. Per-number rate limits ignore
`scope`, so one number cannot be spammed through many accounts.

### `otp.checkCode({ to, code, scope?, ip? }): Promise<CheckResult>`

```ts
type CheckResult =
  | { status: "approved"; challengeId: string; to: string }
  | { status: "invalid_code"; challengeId: string; attemptsRemaining: number }
  | { status: "malformed_code" } // not the right number of digits; no attempt used
  | { status: "expired" }
  | { status: "locked" } // attempts used up; send a new code
  | { status: "no_challenge" } // nothing pending: never sent, replaced, or already used
  | { status: "rate_limited"; scope: RateLimitScope; retryAfterMs: number };
```

Spaces and dashes in the typed code are ignored. Throws `InvalidPhoneError` only when the number itself cannot be read.
Because failures are values, a transaction that wraps the call still commits the attempt it just counted.

### `otp.markVerified({ challengeId }): Promise<Verification>`

Finalizes an `approved` challenge and returns `{ challengeId, verifiedAt }`. Works once. Throws
`NoActiveChallengeError` or `CodeExpiredError` (the approval window passed).

### `otp.verifyCode({ to, code, scope?, ip? }): Promise<Verification>`

`checkCode` then `markVerified`, with a typed error for each non-approved status.

### `OtpConfig`

| Field                     | Default           | Range / meaning                                  |
| ------------------------- | ----------------- | ------------------------------------------------ |
| `codeLength`              | `6`               | 4 to 10 digits                                   |
| `ttlMs`                   | `300000` (5 min)  | integer, 10 seconds to 1 hour                    |
| `maxAttempts`             | `5`               | 1 to 20 wrong guesses before the challenge locks |
| `resendCooldownMs`        | `30000`           | integer, at least 0 and shorter than `ttlMs`     |
| `approvalTtlMs`           | `300000`          | integer; elapsed at exactly this value           |
| `limits.sendPerSubject`   | 5 per hour        | per phone number, across scopes. `null` disables |
| `limits.sendPerIp`        | 20 per hour       | per `ip` you pass. `null` disables               |
| `limits.verifyPerSubject` | 15 per 10 minutes | code submissions per phone number                |
| `limits.verifyPerIp`      | 60 per 10 minutes | code submissions per `ip`                        |

### Phone numbers

```ts
import { parsePhone, tryParsePhone, maskPhone } from "@frame-labs/otp";

parsePhone("(604) 555-0123"); // { e164: "+16045550123", nanpRegion: "CA" }
tryParsePhone("hello"); // null
maskPhone("+16045550123"); // "+1604•••••23"
```

`parsePhone` accepts spaces, dots, dashes (including unicode dashes and a minus sign), parentheses, invisible format
marks, and a leading `00`. It rejects letters, extensions, malformed +1
numbers (invalid area code or exchange), premium-rate (900, 976), toll-free, and other non-geographic numbers, and
anything outside the allowed destinations. By default only +1 numbers in the US and Canada are allowed. This also blocks
the Caribbean +1 area codes and US territories where SMS-pumping fraud concentrates. Widen it on purpose:

```ts
createOtp({ ..., phone: { allow: { nanp: ["US", "CA", "US_TERRITORY"], prefixes: ["+44"] }, defaultCallingCode: "1" } });
```

`InvalidPhoneError.reason` is one of `empty`, `format`, `length`, `invalid_number`, `premium_rate`, `toll_free`,
`region_not_allowed`.

### Errors

Every error extends `OtpError` and carries a stable `code`. Messages never contain a code, a full number or a credential.

| Class                    | `code`                | Extra fields                                     |
| ------------------------ | --------------------- | ------------------------------------------------ |
| `InvalidPhoneError`      | `invalid_phone`       | `reason`                                         |
| `MalformedCodeError`     | `malformed_code`      |                                                  |
| `InvalidCodeError`       | `invalid_code`        | `attemptsRemaining`                              |
| `CodeExpiredError`       | `code_expired`        |                                                  |
| `TooManyAttemptsError`   | `too_many_attempts`   |                                                  |
| `NoActiveChallengeError` | `no_active_challenge` |                                                  |
| `RateLimitedError`       | `rate_limited`        | `scope`, `retryAfterMs`                          |
| `ResendCooldownError`    | `resend_cooldown`     | `retryAfterMs`                                   |
| `SendFailedError`        | `send_failed`         | `retryable`, `provider`, `providerCode`, `cause` |
| `ConfigurationError`     | `configuration`       |                                                  |

### Senders

```ts
interface Sender {
  readonly name: string;
  send(message: {
    to: string;
    body: string;
    expiresInMs?: number; // set by createOtp to the code lifetime
  }): Promise<{ id: string; provider: string; delivered: boolean }>;
}
```

Throw `SendFailedError` from your own sender (anything else is wrapped as a non-retryable send failure).

| Sender                         | Import                | Behaviour                                                                               |
| ------------------------------ | --------------------- | --------------------------------------------------------------------------------------- |
| `createNoopSender()`           | `@frame-labs/otp`     | The default. Delivers nothing, logs nothing, `delivered: false`.                        |
| `createDevLogSender({ log? })` | `@frame-labs/otp`     | Prints the full message **with the code**. Refuses to build when `NODE_ENV=production`. |
| `MemorySender`                 | `@frame-labs/otp`     | Keeps messages in `sent`, and `lastCode(to)`. For tests.                                |
| `createAwsSmsSender(options)`  | `@frame-labs/otp/aws` | AWS End User Messaging SMS `SendTextMessage`. See below.                                |

#### AWS adapter

```ts
import { createAwsSmsSender } from "@frame-labs/otp/aws";

const sender = createAwsSmsSender({
  region: "us-east-1", // where the number lives
  originationIdentity: "phone-0123456789abcdef", // number id, pool id, ARN, E.164 number or sender id
  configurationSetName: "otp", // optional
  maxPriceUsd: "0.05", // optional: refuse anything AWS would price higher
  // credentials: { accessKeyId, secretAccessKey }, // optional: otherwise the default provider chain
  // dryRun: true, // validate permissions and the number without sending or paying
});
```

Messages go out as `TRANSACTIONAL`. When `timeToLiveSeconds` is omitted, a send from `createOtp` asks AWS to stop
trying after the code expires (AWS allows 5 seconds to 72 hours). Set `timeToLiveSeconds` to choose a different bound.
Errors become `SendFailedError`: throttling, internal errors and 5xx are
`retryable`; validation, access, opted-out and missing-resource errors are not. The AWS error is kept as `cause` and its
name as `providerCode`; its message is not copied, because AWS can echo request fields. Pass `client` to share an
existing SDK client or inject a fake. Everything you need to turn AWS on is in [docs/AWS-GO-LIVE.md](docs/AWS-GO-LIVE.md).

### Stores and limiters

```ts
interface ChallengeStore {
  getLatest(subject: SubjectRef): Promise<ChallengeRecord | null>;
  getById(id: string): Promise<ChallengeRecord | null>;
  replacePending(subject: SubjectRef, record: ChallengeRecord): Promise<void>;
  incrementAttempts(id: string, now: number): Promise<{ record: ChallengeRecord; counted: boolean } | null>;
  transition(id: string, from: ChallengeStatus, to: ChallengeStatus, now: number): Promise<boolean>;
}

interface RateLimiter {
  consume(key: string, rule: { limit: number; windowMs: number }): Promise<{ allowed: boolean; retryAfterMs: number }>;
}
```

`incrementAttempts` and `transition` must be atomic (a single `UPDATE ... WHERE` in SQL). They are what make parallel
use safe. [docs/STORES.md](docs/STORES.md) has a Postgres schema and queries. `MemoryChallengeStore` and
`MemoryRateLimiter` are the executable reference: a new store should behave like them (see
`test/memory.test.ts` for the contract as tests). Rate-limit keys are keyed hashes, so a limiter's storage never holds
phone numbers or addresses. The default limiter lives in process memory; use a shared one (Redis, Postgres) when you run
more than one instance. If the limiter throws, the call fails: the library fails closed.

Challenge statuses: `pending`, `approved`, `verified`, `locked`, `expired`, `cancelled`, `send_failed`.

### Events

`onEvent` receives `code_sent`, `send_failed`, `code_approved`, `code_rejected`, `challenge_locked` and `verified`. Payloads
carry a masked number and ids. Never a code, never a full number.

## Security notes

- **No raw codes at rest.** Each challenge stores `HMAC-SHA256(secret, salt | id | scope | code)`. A six-digit
  code has only a million values, so a leaked table is brute-forceable _unless_ an attacker also lacks `secret`. Set
  `secret` (at least 32 characters; required when `NODE_ENV` is `production`) and keep it in your secret manager, not
  the database. Without it the short expiry and attempt limit are the only protection for rows that leak while still live.
- **No phone numbers in the library's storage.** Challenge lookups and rate-limit keys use keyed hashes of the number. Your
  message logs and your provider still see it, as they must.
- **Constant-time comparison** for every secret comparison.
- **Attempts are spent first.** The guess is counted atomically, then compared, so concurrent guessing cannot exceed
  `maxAttempts`. A correct code is consumed by a compare-and-set, so only one parallel submission wins.
- **Fraud controls on by default.** Per-number and per-address limits on sending and checking, a resend cooldown, and
  a destination allow-list that excludes premium, toll-free and Caribbean +1 numbers. Add an address limit by passing
  `ip`, and put your provider's spend cap and country allow-list in front as a second layer.
- **Nothing sensitive in logs.** Error messages and events contain no code, no full number and no credential. The dev log
  sender is the one deliberate exception and refuses to run in production.
- **NUL is rejected.** `scope` and `ip` cannot contain a NUL character, so they cannot shift a boundary inside a keyed hash.
- **A stored subject key is checked.** When the store returns a non-empty `subjectKey`, it has to be the number being
  checked, and a mismatch does not spend an attempt. An empty `subjectKey` means the store looks challenges up by `scope`
  alone, and the code is not bound to the phone number. Bind the number in your store when you can.
- **What it does not do.** It does not detect SIM swaps or VoIP numbers, does not prove that the person typing owns the
  number beyond receiving a code, and does not store or send anything you did not wire up. Treat SMS as a convenience
  factor, not as strong authentication.

## Testing your integration

```ts
import { createOtp, MemoryChallengeStore, MemoryRateLimiter, MemorySender } from "@frame-labs/otp";

const sender = new MemorySender();
const otp = createOtp({ store: new MemoryChallengeStore(), sender, rateLimiter: new MemoryRateLimiter() });
await otp.startVerification({ to: "+16045550123" });
const code = sender.lastCode("+16045550123");
```

Pass `clock` to step time without sleeping.

## Development

```sh
npm ci
npm run lint && npm run typecheck && npm run build && npm run coverage
```

CI runs the same on Node 22 and 24. Pushing a `v*` tag builds the package and attaches the tarball to a GitHub release.
That workflow does not publish to a registry. Publish to the private registry when you mean to.

## License

[MIT](LICENSE)

Copyright (c) 2026 Frame Labs Inc.
