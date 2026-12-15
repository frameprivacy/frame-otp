import {
  PinpointSMSVoiceV2Client,
  SendTextMessageCommand,
  type PinpointSMSVoiceV2ClientConfig,
  type SendTextMessageCommandInput,
  type SendTextMessageCommandOutput,
} from "@aws-sdk/client-pinpoint-sms-voice-v2";
import { ConfigurationError, SendFailedError } from "../errors.js";
import type { Sender, SendReceipt, SmsMessage } from "../types.js";

/** The one call the adapter makes. The real SDK client satisfies it; tests pass a fake. */
export interface AwsSmsClient {
  send(command: SendTextMessageCommand): Promise<Pick<SendTextMessageCommandOutput, "MessageId">>;
}

export interface AwsSmsSenderOptions {
  /**
   * The sending identity: a phone number or pool id/ARN (`phone-...`, `pool-...`), a sender id, or a number in E.164.
   * Required. Buy and register it first; see docs/AWS-GO-LIVE.md.
   */
  originationIdentity: string;
  /** AWS Region of the number. Required unless you pass `client`. */
  region?: string;
  /** Static credentials. Leave out to use the default provider chain (environment, role). Ignored with `client`. */
  credentials?: { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
  /** An existing client, to share configuration or inject a fake. */
  client?: AwsSmsClient;
  /** Applies delivery rules and spend caps. Optional. */
  configurationSetName?: string;
  /** `TRANSACTIONAL` (default) is for one-time codes. */
  messageType?: "TRANSACTIONAL" | "PROMOTIONAL";
  /** Refuses any message AWS would price above this many USD. For example `"0.05"`. Optional safety net. */
  maxPriceUsd?: string;
  /**
   * Seconds AWS keeps trying to deliver before it gives up. Integer from 5 to 259200, the range AWS accepts.
   * When omitted, a message from `createOtp` uses the code lifetime (at least 5 seconds). A direct `send` with no
   * `expiresInMs` leaves AWS on its 72 hour default.
   */
  timeToLiveSeconds?: number;
  /**
   * Asks AWS to validate the request without sending or charging. Use it to test credentials, the origination identity and
   * permissions from a deployment. The sender reports `delivered: false`.
   */
  dryRun?: boolean;
}

/** Error names AWS documents as transient. Trying again later may work. */
const RETRYABLE = new Set([
  "ThrottlingException",
  "InternalServerException",
  "ServiceUnavailableException",
  "RequestTimeout",
  "TimeoutError",
]);

interface AwsErrorShape {
  name?: unknown;
  $retryable?: unknown;
  $metadata?: { httpStatusCode?: number };
}

function describe(cause: unknown): { retryable: boolean; code: string | undefined } {
  const e = (typeof cause === "object" && cause !== null ? cause : {}) as AwsErrorShape;
  const name = typeof e.name === "string" ? e.name : undefined;
  const status = e.$metadata?.httpStatusCode;
  const retryable =
    (name !== undefined && RETRYABLE.has(name)) ||
    e.$retryable !== undefined ||
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500);
  return { retryable, code: name };
}

/** AWS accepts TimeToLive from 5 seconds through 72 hours. */
const AWS_TTL_MIN_SECONDS = 5;
const AWS_TTL_MAX_SECONDS = 259_200;

/**
 * Explicit `timeToLiveSeconds` wins. Otherwise a code lifetime on the message is clamped into the range AWS accepts,
 * so a short code cannot make the request fail validation.
 */
function deliverySeconds(explicit: number | undefined, expiresInMs: number | undefined): number | undefined {
  if (explicit !== undefined) return explicit;
  if (expiresInMs === undefined || !Number.isFinite(expiresInMs)) return undefined;
  return Math.min(AWS_TTL_MAX_SECONDS, Math.max(AWS_TTL_MIN_SECONDS, Math.ceil(expiresInMs / 1000)));
}

function buildClient(options: AwsSmsSenderOptions): AwsSmsClient {
  if (!options.region) throw new ConfigurationError("region is required when no client is passed");
  const config: PinpointSMSVoiceV2ClientConfig = {
    region: options.region,
    maxAttempts: 2,
    ...(options.credentials ? { credentials: options.credentials } : {}),
  };
  return new PinpointSMSVoiceV2Client(config);
}

/**
 * Sends one-time codes as raw SMS through AWS End User Messaging SMS (the `SendTextMessage` API). The library owns the
 * code and its checks; AWS only carries the text.
 *
 * Importing this needs `@aws-sdk/client-pinpoint-sms-voice-v2`, an optional peer dependency.
 */
export function createAwsSmsSender(options: AwsSmsSenderOptions): Sender {
  const originationIdentity = options.originationIdentity.trim();
  if (!originationIdentity) throw new ConfigurationError("originationIdentity is required");
  const maxPrice = options.maxPriceUsd?.trim();
  if (maxPrice && !/^\d+(?:\.\d+)?$/.test(maxPrice))
    throw new ConfigurationError("maxPriceUsd must be a decimal number of US dollars");
  if (
    options.timeToLiveSeconds !== undefined &&
    (!Number.isInteger(options.timeToLiveSeconds) ||
      options.timeToLiveSeconds < AWS_TTL_MIN_SECONDS ||
      options.timeToLiveSeconds > AWS_TTL_MAX_SECONDS)
  )
    throw new ConfigurationError("timeToLiveSeconds must be an integer from 5 to 259200");
  const client = options.client ?? buildClient(options);

  return {
    name: "aws-sms",
    async send(message: SmsMessage): Promise<SendReceipt> {
      const timeToLive = deliverySeconds(options.timeToLiveSeconds, message.expiresInMs);
      const input: SendTextMessageCommandInput = {
        DestinationPhoneNumber: message.to,
        OriginationIdentity: originationIdentity,
        MessageBody: message.body,
        MessageType: options.messageType ?? "TRANSACTIONAL",
        ...(options.configurationSetName ? { ConfigurationSetName: options.configurationSetName } : {}),
        ...(maxPrice ? { MaxPrice: maxPrice } : {}),
        ...(timeToLive !== undefined ? { TimeToLive: timeToLive } : {}),
        ...(options.dryRun ? { DryRun: true } : {}),
      };
      try {
        const out = await client.send(new SendTextMessageCommand(input));
        return { id: out.MessageId ?? "dry-run", provider: "aws-sms", delivered: options.dryRun !== true };
      } catch (cause) {
        const { retryable, code } = describe(cause);
        // The AWS error is kept as `cause` for debugging. Its message can echo request fields, so it is not copied.
        throw new SendFailedError({ provider: "aws-sms", retryable, ...(code ? { providerCode: code } : {}), cause });
      }
    },
  };
}
