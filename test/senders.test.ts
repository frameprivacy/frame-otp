import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError, createDevLogSender, createNoopSender } from "../src/index.js";

describe("noop sender", () => {
  it("delivers nothing and says so", async () => {
    const s = createNoopSender();
    expect(s.name).toBe("noop");
    expect(await s.send({ to: "+16045550123", body: "123456" })).toEqual({
      id: "noop",
      provider: "noop",
      delivered: false,
    });
  });
  it("does not log the message", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await createNoopSender().send({ to: "+16045550123", body: "code 123456" });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("dev log sender", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prints the message with a masked number and reports nothing delivered", async () => {
    const lines: string[] = [];
    const s = createDevLogSender({ log: (l) => lines.push(l) });
    const r = await s.send({ to: "+16045550123", body: "code 123456" });
    expect(r.delivered).toBe(false);
    expect(lines).toEqual(["[otp dev] to +1604•••••23: code 123456"]);
  });

  it("logs to the console by default", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await createDevLogSender().send({ to: "+16045550123", body: "x" });
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  it("refuses to be built in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => createDevLogSender()).toThrow(ConfigurationError);
    expect(() => createDevLogSender({ allowInProduction: true, log: () => undefined })).not.toThrow();
  });
});
