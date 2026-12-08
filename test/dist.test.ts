import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

/** Loaded by URL so type-checking does not need dist to exist yet. */
const load = (file: string) => import(new URL(file, import.meta.url).href) as Promise<Record<string, unknown>>;
const built = existsSync("dist/index.js") && existsSync("dist/index.cjs");

describe.skipIf(!built)("built package", () => {
  it("exposes the same API from ESM and CJS", async () => {
    const esm = await load("../dist/index.js");
    const cjs = createRequire(import.meta.url)("../dist/index.cjs") as Record<string, unknown>;
    expect(Object.keys(cjs).sort()).toEqual(Object.keys(esm).sort());
    for (const name of ["createOtp", "parsePhone", "MemoryChallengeStore", "SendFailedError", "createNoopSender"])
      expect(typeof esm[name]).toBe("function");
  });

  it("exposes the AWS adapter on its own entry point", async () => {
    const esm = await load("../dist/aws.js");
    const cjs = createRequire(import.meta.url)("../dist/aws.cjs") as Record<string, unknown>;
    expect(typeof esm.createAwsSmsSender).toBe("function");
    expect(typeof cjs.createAwsSmsSender).toBe("function");
  });

  it("keeps the core free of the AWS SDK", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("dist/index.js", "utf8")).not.toContain("client-pinpoint-sms-voice-v2");
    expect(readFileSync("dist/index.cjs", "utf8")).not.toContain("client-pinpoint-sms-voice-v2");
  });
});
