import { ConfigurationError } from "../errors.js";
import { maskPhone } from "../phone.js";
import type { Sender, SendReceipt, SmsMessage } from "../types.js";

/**
 * The default sender. It delivers nothing and says so (`delivered: false`), so a missing provider can never look like
 * a working one. It does not log or keep the message.
 */
export function createNoopSender(): Sender {
  return {
    name: "noop",
    send: (): Promise<SendReceipt> => Promise.resolve({ id: "noop", provider: "noop", delivered: false }),
  };
}

export interface DevLogSenderOptions {
  /** Where lines go. Default `console.log`. */
  log?: (line: string) => void;
  /** Required to construct this sender when `NODE_ENV` is `production`. Do not set it. */
  allowInProduction?: boolean;
}

/**
 * Development sender: prints the full message, **code included**, and sends nothing. Refuses to be built in production
 * unless you say otherwise, because it puts live codes in your logs.
 */
export function createDevLogSender(options: DevLogSenderOptions = {}): Sender {
  if (process.env.NODE_ENV === "production" && options.allowInProduction !== true)
    throw new ConfigurationError("The dev log sender prints verification codes and must not run in production");
  const log =
    options.log ??
    ((line: string): void => {
      console.log(line);
    });
  return {
    name: "dev-log",
    send(message: SmsMessage): Promise<SendReceipt> {
      log(`[otp dev] to ${maskPhone(message.to)}: ${message.body}`);
      return Promise.resolve({ id: "dev-log", provider: "dev-log", delivered: false });
    },
  };
}
