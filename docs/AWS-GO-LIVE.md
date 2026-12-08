# Going live with AWS raw SMS

This is the checklist for sending one-time codes through **AWS End User Messaging SMS** (the `pinpoint-sms-voice-v2`
API, IAM prefix `sms-voice:`) with this library. AWS carries the text; the library owns the code, its hashing, expiry,
lockout and rate limits. Prices and timelines below come from AWS documentation and pricing pages at the time of
writing. Confirm them in the console before you commit money.

Nothing in this repository provisions a number, registers a campaign, spends money or sends a message. Every step below
is done by a person in the AWS console.

## 0. Decide what you send to whom

| Recipients       | Origination option                      | Registration                                    | Rough time                     |
| ---------------- | --------------------------------------- | ----------------------------------------------- | ------------------------------ |
| US numbers       | **Toll-free number (TFN)**              | TFN registration (use case: one-time passwords) | up to 15 business days         |
| US numbers       | 10DLC long code                         | Brand, then campaign, then number               | weeks (see section 4)          |
| Canadian numbers | US toll-free with international sending | the same TFN registration                       | same; delivery is best effort  |
| Canadian numbers | Canadian long code                      | none to buy                                     | immediate, but may be filtered |
| Canadian numbers | Canadian short code                     | carrier-approved program                        | months and a large monthly fee |

AWS does not support alphanumeric sender ids in Canada, and US carriers prohibit plain long codes for application
traffic, so a US long code is not an option.

**Recommended path for a Canadian company sending low-volume codes to the US and Canada: one US toll-free number with
international sending enabled.** One number, one registration, no brand or campaign vetting, $2 a month. Canadian
delivery is "best effort" and AWS may substitute a shared number or sender id downstream. If Canadian delivery rates
disappoint, add a Canadian long code (no registration) as a second origination identity and route Canadian numbers to
it, or look at a Canadian short code later. 10DLC is the stronger choice only if you outgrow a toll-free number's
throughput or want a local-looking US number, and it is the slowest path.

## 1. AWS account preparation

1. Sign in to the AWS account that will pay for SMS. The example policy below uses `ACCOUNT_ID` for that account. Add a
   payment method under Billing. SMS is pay-as-you-go.
2. Pick the Region. Number types differ by Region, so open **AWS End User Messaging SMS > Phone numbers > Request phone
   number** in the Region you intend to use and confirm that a toll-free number for the United States is offered. If
   other services stay in one Region for data residency, check there first; if toll-free or 10DLC is not offered, use
   a Region that offers them (often `us-east-1`) for SMS only. Region is a constructor argument (`region`), so the
   application keeps its other Regions. A registration and a number belong to one Region.
3. New accounts start in the **SMS sandbox**: a $1.00 monthly spend limit and delivery only to up to 10 verified
   destination numbers. Use it to test, then request production access (section 5).

## 2. IAM: credentials the application will use

Create a dedicated IAM user (or, better, a role the application assumes) that can do exactly one thing. Do not reuse a
credential that another service already uses.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SendOtpText",
      "Effect": "Allow",
      "Action": "sms-voice:SendTextMessage",
      "Resource": [
        "arn:aws:sms-voice:REGION:ACCOUNT_ID:phone-number/*",
        "arn:aws:sms-voice:REGION:ACCOUNT_ID:pool/*",
        "arn:aws:sms-voice:REGION:ACCOUNT_ID:configuration-set/*"
      ]
    }
  ]
}
```

Replace `REGION` and `ACCOUNT_ID`, and tighten each wildcard to the specific number, pool and configuration set ids once
they exist.
Check the policy in the IAM policy simulator before shipping: AWS evaluates `SendTextMessage` against the origination
identity and the configuration set. Create an access key for the user and store it in the deployment's secret store only.

## 3. Buy and register a toll-free number (recommended)

1. **Phone numbers > Request phone number.** Country: United States. Number type: **Toll-free**. Capabilities: SMS.
   Message type: **Transactional**. Turn on **international sending** if the console offers it, so the number can reach
   Canada. Two-way messaging is optional; AWS handles `STOP` and `HELP` keywords for the number either way.
   Monthly lease is about $2.
2. Choose **Begin registration** and fill in the form (details in section 6). Use case category: **One-time passwords**
   (or two-factor authentication). A toll-free number can only send the use case it was registered for, and AWS can
   revoke it for other traffic, so keep this number for codes only.
3. Submit. Since 15 September 2026 every new toll-free registration needs a public Privacy Policy URL and a Terms and
   Conditions URL, and they must match what users are told at the opt-in.
4. Wait for carrier verification: **up to 15 business days**. The registration status shows in the console. Until it is
   approved, US carriers filter or block messages from the number.
5. Note the number's id (`phone-...`) or ARN. That value is `originationIdentity`.

## 4. The 10DLC path (only if you choose it)

US-only. Company registration is per AWS account and Region.

| Step                                | US-based company                                      | Company based outside the US |
| ----------------------------------- | ----------------------------------------------------- | ---------------------------- |
| 1. Register the brand               | 1 to 2 business days                                  | up to 3 weeks                |
| 2. Optional external vetting        | 1 to 2 business days                                  | up to 3 weeks                |
| 3. Register the campaign            | up to 4 weeks (a manual review can take 4 to 6 weeks) | same                         |
| 4. Request the number, associate it | up to 10 days (association about 14 days)             | same                         |

Fees (approximate): brand registration $4.50 one time plus a $12.50 authentication fee, optional vetting about $40
to $41.50, campaign $10 a month ($2 a month for a low-volume campaign), number $1 a month. A company outside the
US registers as **Private for-profit** with its **federal or provincial Corporation number** (not the CRA Business
Number). The legal name, number and address must all match the registry exactly, or the registration is delayed or
denied. A realistic total for a company outside the US: **6 to 10 weeks** end to end.

## 5. Production access and spend limit

Open an AWS Support case: **Account and Billing > Service Quotas > AWS End User Messaging SMS (Pinpoint)**, Severity
General Limits, Region the one you use, Resource type **General Limits**, Quota **SMS Production Access**, new value
`1`. Answer the questions in the description:

- **Site or app that sends:** the public URL of the application.
- **Type of message:** One Time Password.
- **Countries:** the countries you actually send to, for example the United States and Canada.
- **How customers opt in:** how a person asks for a code, in enough detail that a reviewer can follow it. Attach a
  screenshot of that screen with the consent line (section 7).
- **Message template:** the exact text the application sends. The library default is
  `<brand> code: 123456. It expires in 5 minutes. Never share it.`

AWS replies within about 24 hours and may ask follow-up questions. Request this early; it runs in parallel with
registration. In the same way raise the **monthly SMS spend limit** from the $1.00 default, to a figure you are happy
to lose in an attack (for example $50), so the account's own cap is a second layer behind this library's limits.

Optional but recommended: create a **configuration set** (`otp`) with a CloudWatch or SNS event destination so
delivery failures are visible, and, if the console offers it, an **SMS protect configuration** that allows only the
United States and Canada. The library already refuses other destinations before calling AWS.

## 6. What the registration form asks for

Have these ready before you start, because forms time out and mistakes restart the review.

| Item                                    | Notes                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------- |
| Legal company name                      | Exactly as registered                                                                   |
| Doing business as                       | The public brand, if it differs from the legal name                                     |
| Country and company registration number | Match the registry. In Canada, the corporation number, not the CRA Business Number      |
| Business type                           | For example, private for-profit                                                         |
| Registered street address               | Must match the registry                                                                 |
| Company website                         | A public site a reviewer can open                                                       |
| Privacy Policy URL                      | A public URL. It must say the program texts verification codes                          |
| Terms and Conditions URL                | A public URL that matches what users are told at the opt-in                             |
| Contact name, email, phone              | A person who can answer carrier questions. E.164, no spaces, for example `+12065550100` |
| Brand verification email (10DLC only)   | A named person on the company domain. Not a distribution list                           |
| Use case                                | One-time passwords. Not marketing, not alerts                                           |
| Estimated monthly volume                | Pick the lowest honest bucket                                                           |
| Opt-in workflow description             | The person types their own number and asks for a code                                   |
| Opt-in screenshot (PNG, under 400 KB)   | The screen that shows the consent line                                                  |
| Sample message                          | The exact production text, with a sample code                                           |

## 7. Product follow-ups before the first real send

- **Consent line.** Carriers expect the opt-in screen to name the program and say message and data rates may apply and
  how to stop. Add something like "We will text you one verification code. Message and data rates may apply. Reply STOP
  to opt out." on the screen where the person enters their number, before they ask for a code.
- **Policy text.** The privacy policy and terms must mention verification texts, and match the registration.
- **Sample message.** Keep the production text identical to what you registered. A different template can get the number
  filtered.

## 8. Configure the library

Pass these to `createOtp` and `createAwsSmsSender`. Read them from your own environment. The variable names are yours.

| Option                 | Where                | Value                                                                             |
| ---------------------- | -------------------- | --------------------------------------------------------------------------------- |
| `secret`               | `createOtp`          | 32 random bytes, base64. The code-hash key. Generate once, never rotate casually. |
| `region`               | `createAwsSmsSender` | The Region of the number                                                          |
| `originationIdentity`  | `createAwsSmsSender` | Number id, pool id, ARN or E.164 number                                           |
| `credentials`          | `createAwsSmsSender` | Optional. Leave it out to use the default provider chain.                         |
| `configurationSetName` | `createAwsSmsSender` | Optional                                                                          |
| `maxPriceUsd`          | `createAwsSmsSender` | Optional, for example `"0.05"`                                                    |
| `dryRun`               | `createAwsSmsSender` | `true` to validate everything without sending or paying                           |

Leave the sender unset to keep texting disabled. The default sender delivers nothing.

## 9. Cut over safely

1. Set `dryRun: true` and request a code. AWS validates the call, nothing is sent, and nothing is charged. A permissions
   or number problem appears now as a send failure.
2. Turn dry run off while the account is still in the sandbox, add a phone you control as a verified destination, and
   send a code end to end.
3. Once production access and the toll-free registration are approved, add a second tester number, then open it up.
4. Watch the first days: delivery rate, spend against the cap, and the rate-limit and send-failure logs.

## Cost, order of magnitude

A US message part is about $0.0077 plus a $0.0042 carrier fee (about $0.012). A message to Canada from a toll-free
number is about $0.0058 plus $0.0071 (about $0.013). A toll-free number is $2 a month. At 1,000 codes a month that
is roughly $15 including the number; add $0.01 a message if you turn on the optional SMS protect filtering. Failed
sends and resends cost money, which is why the per-number, per-address and global limits matter.

## Timeline summary

| Path                    | Earliest realistic go-live                                                              |
| ----------------------- | --------------------------------------------------------------------------------------- |
| Toll-free (recommended) | about 3 weeks (registration up to 15 business days, in parallel with production access) |
| 10DLC                   | 6 to 10 weeks for a Canadian company                                                    |
| Canadian long code only | days, but expect filtering and no US coverage                                           |

## Rollback

Stop constructing the AWS sender. The default sender delivers nothing, so nothing is sent. No data migration is
involved.
