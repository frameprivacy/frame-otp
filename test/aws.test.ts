import { SendTextMessageCommand } from "@aws-sdk/client-pinpoint-sms-voice-v2";
import { describe, expect, it } from "vitest";
import { createAwsSmsSender, type AwsSmsClient } from "../src/aws.js";
import { ConfigurationError, createOtp, MemoryChallengeStore, SendFailedError } from "../src/index.js";

const fakeClient = (reply: () => Promise<{ MessageId?: string }>) => {
  const commands: SendTextMessageCommand[] = [];
  const client: AwsSmsClient = {
    send: (command) => {
      commands.push(command);
      return reply();
    },
  };
  return { client, commands };
};

const awsError = (name: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`${name}: details with +16045550123`), { name, ...extra });

describe("createAwsSmsSender", () => {
  it("sends a transactional SendTextMessage with the origination identity", async () => {
    const { client, commands } = fakeClient(() => Promise.resolve({ MessageId: "msg-1" }));
    const s = createAwsSmsSender({ originationIdentity: "phone-abc", client });
    const r = await s.send({ to: "+16045550123", body: "Frame code: 123456" });
    expect(r).toEqual({ id: "msg-1", provider: "aws-sms", delivered: true });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.input).toEqual({
      DestinationPhoneNumber: "+16045550123",
      OriginationIdentity: "phone-abc",
      MessageBody: "Frame code: 123456",
      MessageType: "TRANSACTIONAL",
    });
  });

  it("passes the optional settings through", async () => {
    const { client, commands } = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    const s = createAwsSmsSender({
      originationIdentity: "+18885550100",
      client,
      configurationSetName: "frame-otp",
      maxPriceUsd: "0.05",
      timeToLiveSeconds: 300,
      messageType: "PROMOTIONAL",
    });
    await s.send({ to: "+16045550123", body: "x" });
    expect(commands[0]?.input).toMatchObject({
      ConfigurationSetName: "frame-otp",
      MaxPrice: "0.05",
      TimeToLive: 300,
      MessageType: "PROMOTIONAL",
    });
    expect(commands[0]?.input).not.toHaveProperty("DryRun");
  });

  it("dry run validates without sending and reports nothing delivered", async () => {
    const { client, commands } = fakeClient(() => Promise.resolve({}));
    const s = createAwsSmsSender({ originationIdentity: "phone-abc", client, dryRun: true });
    const r = await s.send({ to: "+16045550123", body: "x" });
    expect(commands[0]?.input).toMatchObject({ DryRun: true });
    expect(r).toEqual({ id: "dry-run", provider: "aws-sms", delivered: false });
  });

  it.each([
    ["ThrottlingException", {}, true],
    ["InternalServerException", {}, true],
    ["ServiceUnavailableException", {}, true],
    ["SomethingNew", { $metadata: { httpStatusCode: 503 } }, true],
    ["SomethingNew", { $metadata: { httpStatusCode: 429 } }, true],
    ["SomethingNew", { $metadata: { httpStatusCode: 408 } }, true],
    ["SomethingNew", { $retryable: { throttling: false } }, true],
    ["ValidationException", { $metadata: { httpStatusCode: 400 } }, false],
    ["AccessDeniedException", {}, false],
    ["ConflictException", {}, false],
    ["ResourceNotFoundException", {}, false],
  ])("maps %s %j to retryable=%s", async (name, extra, retryable) => {
    const { client } = fakeClient(() => Promise.reject(awsError(name, extra)));
    const s = createAwsSmsSender({ originationIdentity: "phone-abc", client });
    const err = (await s
      .send({ to: "+16045550123", body: "secret 123456" })
      .catch((e: unknown) => e)) as SendFailedError;
    expect(err).toBeInstanceOf(SendFailedError);
    expect(err.retryable).toBe(retryable);
    expect(err.providerCode).toBe(name);
    expect(err.provider).toBe("aws-sms");
    // The AWS message can echo request fields; ours must not.
    expect(err.message).not.toContain("5550123");
    expect(err.message).not.toContain("123456");
    expect((err.cause as Error).message).toContain(name);
  });

  it("copes with non-error rejections", async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const { client } = fakeClient(() => Promise.reject(undefined));
    const s = createAwsSmsSender({ originationIdentity: "phone-abc", client });
    const err = (await s.send({ to: "+16045550123", body: "x" }).catch((e: unknown) => e)) as SendFailedError;
    expect(err).toMatchObject({ retryable: false, providerCode: undefined });
  });

  it("validates its options", () => {
    const { client } = fakeClient(() => Promise.resolve({}));
    expect(() => createAwsSmsSender({ originationIdentity: " ", client })).toThrow(ConfigurationError);
    expect(() => createAwsSmsSender({ originationIdentity: "phone-abc" })).toThrow(ConfigurationError);
    expect(() => createAwsSmsSender({ originationIdentity: "phone-abc", client, maxPriceUsd: "$1" })).toThrow(
      ConfigurationError,
    );
    expect(() => createAwsSmsSender({ originationIdentity: "phone-abc", client, timeToLiveSeconds: 0 })).toThrow(
      ConfigurationError,
    );
    expect(() => createAwsSmsSender({ originationIdentity: "phone-abc", client, timeToLiveSeconds: 4 })).toThrow(
      ConfigurationError,
    );
    expect(() => createAwsSmsSender({ originationIdentity: "phone-abc", client, timeToLiveSeconds: 259_201 })).toThrow(
      ConfigurationError,
    );
  });

  it("trims the origination identity", async () => {
    const { client, commands } = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    const s = createAwsSmsSender({ originationIdentity: "  phone-abc  ", client });
    await s.send({ to: "+16045550123", body: "x" });
    expect(commands[0]?.input.OriginationIdentity).toBe("phone-abc");
  });

  it("uses the code lifetime as TimeToLive and clamps it into the AWS range", async () => {
    const five = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    await createAwsSmsSender({ originationIdentity: "phone-abc", client: five.client }).send({
      to: "+16045550123",
      body: "x",
      expiresInMs: 300_000,
    });
    expect(five.commands[0]?.input.TimeToLive).toBe(300);

    const short = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    await createAwsSmsSender({ originationIdentity: "phone-abc", client: short.client }).send({
      to: "+16045550123",
      body: "x",
      expiresInMs: 1_000,
    });
    expect(short.commands[0]?.input.TimeToLive).toBe(5);

    const huge = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    await createAwsSmsSender({ originationIdentity: "phone-abc", client: huge.client }).send({
      to: "+16045550123",
      body: "x",
      expiresInMs: 300_000_000,
    });
    expect(huge.commands[0]?.input.TimeToLive).toBe(259_200);

    const explicit = fakeClient(() => Promise.resolve({ MessageId: "m" }));
    await createAwsSmsSender({ originationIdentity: "phone-abc", client: explicit.client, timeToLiveSeconds: 60 }).send(
      {
        to: "+16045550123",
        body: "x",
        expiresInMs: 300_000,
      },
    );
    expect(explicit.commands[0]?.input.TimeToLive).toBe(60);
  });

  it("builds a real SDK client from a region without calling AWS", () => {
    const s = createAwsSmsSender({
      originationIdentity: "phone-abc",
      region: "ca-central-1",
      credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example" },
    });
    expect(s.name).toBe("aws-sms");
    const t = createAwsSmsSender({ originationIdentity: "phone-abc", region: "ca-central-1" });
    expect(t.name).toBe("aws-sms");
  });

  it("works end to end under createOtp", async () => {
    const { client, commands } = fakeClient(() => Promise.resolve({ MessageId: "msg-9" }));
    const otp = createOtp({
      store: new MemoryChallengeStore(),
      sender: createAwsSmsSender({ originationIdentity: "phone-abc", client }),
      brand: "Frame",
    });
    const r = await otp.startVerification({ to: "(604) 555-0123" });
    expect(r).toMatchObject({ provider: "aws-sms", messageId: "msg-9", delivered: true });
    expect(commands[0]?.input.TimeToLive).toBe(300);
    const body = commands[0]?.input.MessageBody ?? "";
    const code = /\b(\d{6})\b/.exec(body)?.[1] ?? "";
    expect((await otp.verifyCode({ to: "+16045550123", code })).verifiedAt).toBeGreaterThan(0);
  });
});
