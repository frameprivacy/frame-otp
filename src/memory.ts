import type {
  ChallengeRecord,
  ChallengeStatus,
  ChallengeStore,
  RateLimiter,
  RateLimitRule,
  RateLimitVerdict,
  Sender,
  SendReceipt,
  SmsMessage,
  SubjectRef,
} from "./types.js";

const refKey = (s: SubjectRef): string => `${s.scope ?? ""}\u0000${s.subjectKey}`;

/**
 * Reference {@link ChallengeStore} that keeps everything in process memory. Meant for tests, local development and as
 * the executable specification of the store contract. It is not shared between processes, so do not use it in a
 * deployment with more than one instance. JavaScript runs one task at a time, so each method is atomic.
 */
export class MemoryChallengeStore implements ChallengeStore {
  private readonly byId = new Map<string, ChallengeRecord>();
  private readonly latestBySubject = new Map<string, string>();
  private readonly pendingBySubject = new Map<string, string>();

  getLatest(subject: SubjectRef): Promise<ChallengeRecord | null> {
    const id = this.latestBySubject.get(refKey(subject));
    return Promise.resolve((id ? this.byId.get(id) : undefined) ?? null);
  }

  getById(id: string): Promise<ChallengeRecord | null> {
    return Promise.resolve(this.byId.get(id) ?? null);
  }

  replacePending(subject: SubjectRef, record: ChallengeRecord): Promise<void> {
    const key = refKey(subject);
    const pendingId = this.pendingBySubject.get(key);
    if (pendingId !== undefined) {
      const old = this.byId.get(pendingId);
      if (old?.status === "pending")
        this.byId.set(pendingId, { ...old, status: "cancelled", updatedAt: record.createdAt });
    }
    this.latestBySubject.set(key, record.id);
    this.pendingBySubject.set(key, record.id);
    this.byId.set(record.id, record);
    return Promise.resolve();
  }

  incrementAttempts(id: string, now: number): Promise<{ record: ChallengeRecord; counted: boolean } | null> {
    const rec = this.byId.get(id);
    if (rec?.status !== "pending") return Promise.resolve(null);
    if (rec.attempts >= rec.maxAttempts) return Promise.resolve({ record: rec, counted: false });
    const next = { ...rec, attempts: rec.attempts + 1, updatedAt: now };
    this.byId.set(id, next);
    return Promise.resolve({ record: next, counted: true });
  }

  transition(id: string, from: ChallengeStatus, to: ChallengeStatus, now: number): Promise<boolean> {
    const rec = this.byId.get(id);
    if (rec?.status !== from) return Promise.resolve(false);
    this.byId.set(id, { ...rec, status: to, updatedAt: now });
    if (from === "pending") {
      const key = refKey({ scope: rec.scope, subjectKey: rec.subjectKey });
      if (this.pendingBySubject.get(key) === id) this.pendingBySubject.delete(key);
    }
    return Promise.resolve(true);
  }

  /** Test helper: every record, oldest first. */
  all(): ChallengeRecord[] {
    return [...this.byId.values()];
  }
}

/** Fixed-window {@link RateLimiter} in process memory. The default limiter; inject a shared one for several instances. */
export class MemoryRateLimiter implements RateLimiter {
  /** `windowMs` is the rule this key was last counted with, so a sweep does not borrow another key's window. */
  private readonly windows = new Map<string, { start: number; count: number; windowMs: number }>();

  constructor(private readonly clock: () => number = Date.now) {}

  consume(key: string, rule: RateLimitRule): Promise<RateLimitVerdict> {
    const now = this.clock();
    let w = this.windows.get(key);
    if (!w || now - w.start >= rule.windowMs) {
      w = { start: now, count: 0, windowMs: rule.windowMs };
      this.windows.set(key, w);
      if (this.windows.size > 50_000) this.sweep(now);
    } else {
      w.windowMs = rule.windowMs;
    }
    if (w.count >= rule.limit)
      return Promise.resolve({ allowed: false, retryAfterMs: Math.max(1, w.start + rule.windowMs - now) });
    w.count += 1;
    return Promise.resolve({ allowed: true, retryAfterMs: 0 });
  }

  private sweep(now: number): void {
    for (const [k, w] of this.windows) if (now - w.start >= w.windowMs) this.windows.delete(k);
  }
}

/** A {@link Sender} that keeps messages in an array instead of sending them. For tests. */
export class MemorySender implements Sender {
  readonly name = "memory";
  readonly sent: SmsMessage[] = [];

  send(message: SmsMessage): Promise<SendReceipt> {
    this.sent.push(message);
    return Promise.resolve({ id: `memory-${String(this.sent.length)}`, provider: this.name, delivered: true });
  }

  /** The six (or so) digit code in the most recent message to `to`. */
  lastCode(to: string): string | undefined {
    const m = [...this.sent].reverse().find((x) => x.to === to);
    return m ? /\b(\d{4,10})\b/.exec(m.body)?.[1] : undefined;
  }
}
