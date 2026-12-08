import {
  createOtp,
  MemoryChallengeStore,
  MemoryRateLimiter,
  MemorySender,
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
