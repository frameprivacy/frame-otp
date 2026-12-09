# Writing a store

A store is five methods over one table. Two of them must be atomic. Here is a Postgres version with `pg`; the same
shape works with any database that has a conditional update.

## Table

```sql
CREATE TABLE otp_challenges (
  id           uuid PRIMARY KEY,
  scope        text,
  subject_key  text NOT NULL,
  salt         text NOT NULL,
  code_hash    text NOT NULL,
  status       text NOT NULL DEFAULT 'pending',
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  created_at   bigint NOT NULL,
  expires_at   bigint NOT NULL,
  updated_at   bigint NOT NULL
);
CREATE INDEX otp_challenges_subject ON otp_challenges (subject_key, created_at DESC);
-- At most one pending challenge per subject, enforced by the database:
CREATE UNIQUE INDEX otp_challenges_one_pending
  ON otp_challenges (coalesce(scope, ''), subject_key) WHERE status = 'pending';
```

`subject_key` is already a keyed hash. The table holds no phone number and no code.

## Store

```ts
import type { Pool } from "pg";
import type { ChallengeRecord, ChallengeStatus, ChallengeStore, SubjectRef } from "@frame-labs/otp";

const row = (r: Record<string, unknown>): ChallengeRecord => ({
  id: r.id as string,
  scope: (r.scope as string | null) ?? null,
  subjectKey: r.subject_key as string,
  salt: r.salt as string,
  codeHash: r.code_hash as string,
  status: r.status as ChallengeStatus,
  attempts: r.attempts as number,
  maxAttempts: r.max_attempts as number,
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  updatedAt: Number(r.updated_at),
});

export const pgStore = (pool: Pool): ChallengeStore => ({
  async getLatest(s: SubjectRef) {
    const { rows } = await pool.query(
      `SELECT * FROM otp_challenges WHERE coalesce(scope, '') = $1 AND subject_key = $2 ORDER BY created_at DESC LIMIT 1`,
      [s.scope ?? "", s.subjectKey],
    );
    return rows[0] ? row(rows[0]) : null;
  },

  async getById(id) {
    const { rows } = await pool.query("SELECT * FROM otp_challenges WHERE id = $1", [id]);
    return rows[0] ? row(rows[0]) : null;
  },

  async replacePending(s, r) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE otp_challenges SET status = 'cancelled', updated_at = $3
          WHERE coalesce(scope, '') = $1 AND subject_key = $2 AND status = 'pending'`,
        [s.scope ?? "", s.subjectKey, r.createdAt],
      );
      await client.query(
        `INSERT INTO otp_challenges (id, scope, subject_key, salt, code_hash, status, attempts, max_attempts, created_at, expires_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'pending',0,$6,$7,$8,$9)`,
        [r.id, r.scope, r.subjectKey, r.salt, r.codeHash, r.maxAttempts, r.createdAt, r.expiresAt, r.updatedAt],
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  },

  // Atomic: one statement counts the guess only while it is pending and under the cap.
  async incrementAttempts(id, now) {
    const up = await pool.query(
      `UPDATE otp_challenges SET attempts = attempts + 1, updated_at = $2
        WHERE id = $1 AND status = 'pending' AND attempts < max_attempts RETURNING *`,
      [id, now],
    );
    if (up.rows[0]) return { record: row(up.rows[0]), counted: true };
    const cur = await pool.query("SELECT * FROM otp_challenges WHERE id = $1 AND status = 'pending'", [id]);
    return cur.rows[0] ? { record: row(cur.rows[0]), counted: false } : null;
  },

  // Atomic compare-and-set.
  async transition(id, from, to, now) {
    const { rowCount } = await pool.query(
      "UPDATE otp_challenges SET status = $3, updated_at = $4 WHERE id = $1 AND status = $2",
      [id, from, to, now],
    );
    return rowCount === 1;
  },
});
```

## Contract checklist

- `getLatest` returns the newest record of **any** status. The library reads the status itself.
- `replacePending` cancels and inserts in one transaction. Two parallel sends for one subject must leave exactly one
  pending record.
- `incrementAttempts` returns `null` when the record is not pending, `counted: false` when `attempts` already equals
  `maxAttempts`, and never goes above `maxAttempts`.
- `transition` returns `true` for exactly one caller when several race to make the same change.
- Records carry no code and no phone number. Keep `salt` and `codeHash` together with the row. `salt` is 16 random
  bytes as base64url. `codeHash` is HMAC-SHA256 (32 bytes) as base64url. A store that packs both into one binary column
  concatenates the raw bytes, salt first (48 bytes).
- If `getLatest` returns an empty `subjectKey`, the library does not bind the code to the phone number. A non-empty
  `subjectKey` that is not the number being checked is rejected, and no attempt is counted.
- Delete old rows on a schedule (for example finished challenges older than a day). The library never deletes.
- Map statuses to your own enum if you must, as long as the seven values stay distinguishable.

## Rate limiters

`RateLimiter.consume(key, { limit, windowMs })` must count the hit and answer in one step. A fixed window over Redis
(`INCR` plus `PEXPIRE`) or a Postgres upsert both work. The keys are keyed hashes, safe to store.
