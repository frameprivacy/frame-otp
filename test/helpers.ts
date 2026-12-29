import {
  createOtp,
  MemoryChallengeStore,
  MemoryRateLimiter,
  MemorySender,
  type ChallengeStore,
  type OtpEvent,
  type OtpOptions,
} from "../src/index.js";

export const PHONE = "+16045550123";
export const PHONE_TYPED = "(604) 555-0123";

export function setup(options: Partial<OtpOptions> = {}) {
  const time = { now: 1_700_000_000_000 };
  const clock = () => time.now;
  const store = new MemoryChallengeStore();
  const sender = new MemorySender();
  const events: OtpEvent[] = [];
  const otp = createOtp({
    store,
    sender,
    secret: "test-secret",
    clock,
    rateLimiter: new MemoryRateLimiter(clock),
    onEvent: (e) => events.push(e),
    ...options,
  });
  const advance = (ms: number) => {
    time.now += ms;
  };
  const code = () => {
    const c = sender.lastCode(PHONE);
    if (!c) throw new Error("no code was sent");
    return c;
  };
  return { otp, store, sender, events, time, advance, code };
}

export const wrongCode = (right: string) => (right === "000000" ? "111111" : "000000");

/** Forwards every store call to `inner`, with optional overrides for the methods under test. */
export function delegateStore(inner: ChallengeStore, overrides: Partial<ChallengeStore> = {}): ChallengeStore {
  return {
    getLatest: (subject) => inner.getLatest(subject),
    getById: (id) => inner.getById(id),
    replacePending: (subject, record) => inner.replacePending(subject, record),
    incrementAttempts: (id, now) => inner.incrementAttempts(id, now),
    transition: (id, from, to, now) => inner.transition(id, from, to, now),
    ...overrides,
  };
}
