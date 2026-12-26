# Consumer fiat integration

The first slice supports authenticated quotes and durable simulated Receive/Send orders. It does not transfer money. Fonbnk is one quote adapter, not the data model or mobile API.

## Boundaries

- `FiatProvider` owns provider discovery, quote normalization and the future execution port. Money crosses it as integer strings with currency and decimals. Provider references remain opaque strings.
- `FiatProviderRegistry` selects enabled adapters. A provider outage does not hide another provider's working route. Each existing quote/order pins provider, environment and route; failover never moves an in-flight order to another provider.
- `FiatService` owns validation, idempotency and workflow rules. `FiatStore` isolates persistence; `PgFiatStore` uses PostgreSQL with unique keys and transactional event reduction.
- `FiatController` accepts Consumer-authenticated requests. No client-selected owner, wallet destination, verification status or provider status is trusted.
- The mobile screen uses the normalized contract only. It has no provider credentials, SDKs or signing shortcuts.

## Local preview

Set `FIAT_ENABLED_PROVIDERS=simulator,fonbnk` in backend `.env`. Set Fonbnk's sandbox credential pair separately if using its quote preview. Restart the backend after configuration changes. Open Receive → Naira or Send → Bank transfer (the option labels may evolve).

The simulator uses a fixed NGN 1500/USDC price and returns no usable bank/payment address. Simulated payments never update the real Balance or existing chain Activity. It supports payment received, completion, pre-funding failure, post-funding return, expiry and late-receipt review. Orders and updates survive restart. A creation left uncertain for two minutes becomes `needs_attention` when read, rather than being silently retried. Expired awaiting-payment orders become expired on read; late receipts remain reviewable.

Fonbnk performs real authenticated sandbox discovery/limits/quotes. Its order capability is false because the current sandbox account returns 403 at order creation. No Fonbnk order or KYC mutation is made from the app.

All fiat routes are disabled in production in this slice, even if test providers are configured. Existing records can be inspected but cannot be simulated in production. The registry's production gate must be deliberately replaced with verified per-provider production eligibility when live execution is implemented; changing environment variables alone is insufficient.

## Adding or replacing a provider

1. Implement `FiatProvider` in `providers/`. Translate provider fields, errors, exact amounts and network/mint identity there. Reject unsupported required fields or ambiguous money units.
2. Advertise only proven capabilities; quote-only is valid. Temporary bank account, permanent account, fiat holding and third-party receipt are independent claims. A shared/manual bank instruction is not a temporary account.
3. Register the adapter under `FIAT_PROVIDERS` in `fiat.module.ts`, and enable its name in server configuration. Do not add vendor branches in the service, mobile screen or schema.
4. Run the same service/store tests with its normalized fixtures, adapter contract tests and authenticated sandbox proof. Check min/max/step, quote expiry, fees, KYC, refunds and account permissions.
5. Keep the old adapter available for its existing orders until those are terminal/reconciled. Disable its new route selection separately when introducing a production routing policy.

No provider swap should require rewriting the screens or changing stored order columns. Matching API capability is still necessary: a quote adapter cannot substitute for actual collection, verification or bank settlement. Business onboarding time is outside this code's control.

## Before real execution

The service currently rejects every non-simulation order, independently of adapter flags. Remove that restriction only after implementing server-resolved vault destinations, direction-specific verification, provider order reconciliation, authenticated webhook inbox, and chain evidence. USDC debits must use the existing SpendService with all Consumer/presence proofs and message binding preserved. Provider payout completion is separate from chain debit confirmation. Returns must be observed before claiming money restored.

These are still open: permanent/temporary account issuance, Sumsub hosted flow, actual NGN holding/manual conversion, direct fiat-to-fiat, provider webhooks, real Spend preparation/submission, and real chain/bank Activity linkage. The current simulator validates the workflow but does not prove those integrations. Merchant Checkout/settlement has not changed.

## Validation

- Backend tests: `npm test --workspace @prydd/backend -- --runInBand src/fiat`.
- Mobile contract tests: `npm test --workspace @prydd/mobile -- --runInBand utils/__tests__/fiat.test.ts`.
- PostgreSQL HTTP test: supply `FIAT_PG_TEST_DATABASE_URL` via a secret environment, run `src/fiat/fiat.pg.spec.ts` from the backend workspace. It creates and removes a unique isolated schema; auth is explicitly mocked only in that test. Tests cover concurrent creates, update dedupe, changed payloads, ownership, restart and return state.
- `npm run check-types` checks the workspace.
- `apps/backend/scripts/probe-fonbnk.mjs` independently exercises the sandbox API without orders or fund movement.

The local development migration has been applied. No remote environment was migrated or deployed.

## Banking adapters and unified funding (2026-09-09)

Actual implementations are under `banking/`: Nomba collection/payout and Paga subsidiary accounts/payout, behind `BankAccountProvider` and `BankPayoutProvider`. They do not advertise conversion capability. `BankingRegistry` is registered in FiatModule; authenticated `GET /fiat/banking/capabilities` shows configured sandbox providers. Set `FIAT_BANKING_PROVIDERS=nomba` for credential-free Nomba exploration; Paga additionally needs its three `PAGA_SANDBOX_*` keys. These are developer capabilities, not consumer money execution endpoints. Production remains disabled.

`funding/funding-planner.ts` values separate NGN/USDC holdings and funds sends from destination currency first, requesting an executable quote only for the shortfall. `planSendAll` accounts for fees and all available source holdings. Display valuation is indicative, not a spend quote. `funding/funding-state.ts` tracks the conversion and final send separately, requires trusted reconciliation, preserves converted funds after final-send failure, and rejects fixture/webhook evidence as settlement.

Run from the repository root:

```sh
# Offline example: NGN 500000 + USDC 100, direct and combined sends, fees and send-all
node apps/backend/scripts/demo-unified-funding.cjs

# Actual Nomba adapter against the provider's public sandbox; no real money
node apps/backend/scripts/probe-nomba-adapter.cjs

# Both adapters plus shared funding rules and workflow tests
npm test --workspace @prydd/backend -- --runInBand src/fiat/banking src/fiat/funding
```

Nomba's actual adapter probe accepted account creation and payout submission as fixtures, then rejected inconsistent transaction requery. Its public sandbox cannot prove production settlement or idempotency. Paga's tests mock documented HTTP contracts because authenticated sandbox keys remain unavailable. The Paga subsidiary debit and Business bank payout are separate treasury legs; do not submit the second by repeating the first after a timeout. Sandbox operation evidence is always fixture, including a matched Paga requery. No NGN/USDC conversion endpoint is invented.

The isolated unified simulation below now connects mobile balance, receive, quote, reservation and background execution. Real reconciliation-to-ledger posting, live conversion and final SpendService integration still need implementation and provider evidence. Existing consumer Balance remains chain-backed.

`funding/funding-store.ts` adds PostgreSQL-backed reservation intents: locked reconciled holdings, atomic reservations, owner-scoped idempotency, pinned provider/destination/action references and immutable stored plans. `funding-store.sql` is an isolated-test schema initializer, not an applied production migration. Fresh reconciled holdings are required for new intents. Provider execution, reconciliation posting and terminal reservation release are not wired into this store yet; do not expose it as a live consumer send endpoint. Integration tests use `FIAT_PG_TEST_DATABASE_URL` and clean up only their randomly named schema.

## Complete unified simulation

`unified/` connects authenticated HTTP endpoints, isolated PostgreSQL holdings, the shared funding planner and a three-second background worker. Migration `0059_unified_fiat_simulation.sql` creates its separate table. Both migrations have been applied locally. Set `FIAT_UNIFIED_SIMULATION=true` in the backend environment and restart the backend. Production rejects this flow regardless of the flag.

In a mobile development build, open Receive or Send → Fiat → **Test unified NGN + USDC balance**. The screen lives at `apps/mobile/app/(fiat)/unified.tsx`. Its balances are test holdings, separate from real Cash and the Solana vault.

1. Receive `500000` NGN and `100` USDC. Select USD display: the estimated total is `400.00 USD` using this workbench's fixed fixture rate, not a market price.
2. Preview a `600000` NGN send to a synthetic destination. It reserves the existing `500000` NGN and converts only the `100000` NGN shortfall from USDC. Confirm once; the worker advances conversion and delivery, and the screen polls activity.
3. Alternatively, from those original holdings, preview `150` USDC: it spends `100` USDC directly and converts enough NGN for the remaining `50` USDC. Send All quotes the combined available holdings. Fixture fees are zero; the shared planner supports explicit fees.
4. Enable manual test steps before confirmation to inject failures. A failure before conversion releases the original reservations. After conversion, failure releases the payout reservation and retains the converted destination currency. Restarting the backend preserves holdings, orders and automatic execution.

Routes are `GET /fiat/unified`, `POST /fiat/unified/receive`, `POST /fiat/unified/quotes`, `POST /fiat/unified/orders`, and `POST /fiat/unified/orders/:id/advance`. All require Consumer authentication and derive ownership on the server. Amounts are integer strings in minor units. Mutations are idempotent; holdings and reservations change under an owner row lock. Quotes bind destination and plan, expire after ten minutes, and are checked again when reserving funds.

This workbench proves the application workflow without sending bank or blockchain transactions. It does not create a usable virtual account or establish a provider conversion route. Its aggregate storage is intentionally isolated from the production reservation store; enabling real execution requires verified provider reconciliation and the existing SpendService authorization flow.

Run mobile contracts with both `utils/__tests__/fiat.test.ts` and `utils/__tests__/unified-fiat.test.ts`. The HTTP/PostgreSQL suite is `src/fiat/unified/unified.pg.spec.ts`, enabled with `FIAT_PG_TEST_DATABASE_URL`; it creates and removes an isolated test schema. Native device visual testing remains separate.

## Durable execution groundwork (2026-09-09)

The production-oriented funding store now atomically applies reconciled events to holdings, reservations, intent state and an append-only journal. Conversion source debit and destination credit are separate observations. Destination credit is fully reserved until both sides are confirmed; a failed final payout retains converted funds. Unknown outcomes retain reservations. Reused settlement evidence and conflicting event retries are rejected.

`funding/funding-executor.ts` coordinates one execution/reconciliation step using pinned provider ports. Read-only readiness checks require valid quotes and, for USDC, a persisted transfer binding with required signatures before claiming payout. An atomic started-event claim permits only one automatic submission attempt. A timeout or crash after that claim requires requery using the same reference; it never silently repeats an uncertain payment. Ports must authenticate and match actual evidence. There are no default executable ports and this executor is not scheduled or HTTP-exposed.

`funding/funding-spend.bridge.ts` prepares a vault spend through the existing TransferService/SpendService, retaining its transfer intent and approval requirements. It verifies the authenticated owner and pinned vault, network, mint, beneficiary and amount. It refuses the login-free simulator identity. This is preparation only: durable linkage to the returned transfer intent, signed submission and chain reconciliation must be connected before exposing it.

These are internal components, not a declaration of real-money readiness. The funding SQL remains an isolated integration-test initializer, not a production migration. Live deposit ingestion, account provisioning, executable conversion, concrete execution ports, authorized transfer binding and production rollout remain outstanding. The public sandbox probe evidence is in `docs/specs/public-fiat-sandbox-probes.md`.

The simulator currency cards now show available funds (settled minus reserved), with reservations labelled separately. An NGN-only conversion regression checks the intermediate and final balances so converted funds cannot appear spendable twice.

## Provider-backed Naira account provisioning

`banking/accounts.service.ts` now calls a credentialed sandbox adapter and stores its actual response per owner/provider/environment. GET/POST `/fiat/banking/accounts` are Consumer-authenticated. Local simulator mode uses the explicit `/dev/fiat/banking/accounts` route and its loopback-only guard; this still calls the provider sandbox, never the unified simulator. In the mobile test screen select **Provider sandbox: Naira account**. The standalone account screen also appears in the normal fiat screen.

Paga is the current local integration target; Nomba is on hold. Select `FIAT_BANKING_PROVIDERS=paga` and `FIAT_NGN_ACCOUNT_PROVIDER=paga` with the three `PAGA_SANDBOX_*` credentials in the ignored backend environment. No keys appear in the mobile bundle. Before creating accounts, run this read-only check from the repository root:

```sh
node --env-file=apps/backend/.env apps/backend/scripts/probe-paga-adapter.cjs
```

Once an owned sandbox account exists, append `--account=ACCOUNT_REFERENCE` to verify retrieval and its actual balance. The script only permits the two official sandbox hosts and read operations, and omits identities, balances and secrets from its report.

Migrations0043 and0044 have been applied locally: ownership uniqueness, persisted create claims, and an active external account number cannot be assigned to two users for one provider/environment. Unknown outcomes stay `needs_attention`; a page refresh never repeats account creation. The optional BVN and submitted identity fields are forwarded to the provider but are not stored in this provisioning table. A returned account does not establish regulatory eligibility or prove deposits/payouts settle.

HTTP/PostgreSQL tests exercise persistence and request concurrency with controlled provider responses. Configuration presence alone does not prove access: on 2026-09-09 at 22:33 UTC, both tested Paga APIs rejected the configured keys with HTTP 401. No official sandbox account or money movement has been verified. The account endpoint's `available` flag currently describes configured capability, not a successful provider authentication check.

For a timed-out creation, use **Check account status** in the mobile account screen. `POST /fiat/banking/accounts/reconcile` (or its guarded `/dev` equivalent) takes `{accountId}` and reads the provider using the owner's persisted account reference. A matched active account is saved without submitting another creation or changing balances. Unknown accounts, authentication failures and identity/uniqueness conflicts retain `needs_attention`; this action cannot repair a request that never created an account. Concurrent failed reads cannot undo another successful recovery. The current verification is 303 backend fiat tests, including isolated PostgreSQL suites, and 15 mobile contract tests; provider boundaries in automated tests use controlled responses.

## Observed balances and Paga NGN transfers

The mobile account screens now call `GET /fiat/balances` to read an owned Paga account and owned Solana vault through the provider API and RPC. These observations are not simulator credits or ledger reservations. Missing balances remain null. Sandbox bank holdings are never combined with mainnet tokens. Any displayed USD total is an indicative quote, not executable USDC settlement.

`GET /fiat/banking/transfers`, `POST /fiat/banking/transfers/quotes` and `POST /fiat/banking/transfers` connect the Paga subsidiary-account transfer path. Both source and recipient must be active owned Prydd Paga accounts. Source ownership is derived from the session; the recipient is checked with Paga before preview. Submission checks the provider balance, persists a stable claim and calls the documented transfer endpoint once. Matched exact source debit and destination credit permit sandbox completion; uncertain outcomes retain `needs_attention` and block another outgoing submission until reconciled. Fees remain unknown rather than being fabricated as zero.

The local-only developer routes use the `/dev` prefix and the existing explicit guard. Open **Naira account → Send to another Prydd Paga account**. Migration0045 for durable transfer intents has been applied locally. Provider credentials and two provisioned sandbox accounts are needed to run the actual external transfer; the HTTP/PG integration tests use controlled provider responses and do not prove tenant settlement.

Fonbnk development is parked. Its existing code is retained, but it is not the selected implementation path or a dependency of observed balances. Nomba and Paga adapters are prepared separately for branch review, with shared mobile/API/persistence code merged on an integration branch. Cross-asset execution, external NGN bank payouts and funded end-to-end verification remain required before declaring the goal complete.

## Naira ramps: PAJ deposits, bank sends on PAJ or Paycrest

The consumer naira rails run through the provider-neutral `FiatService`:

- `providers/paj-fiat.provider.ts` (`paj:ngn-usdc`): PAJ opens a bank account for one deposit; the Consumer transfers the exact naira and PAJ delivers USDC straight to their Squads vault. The app shows the account for `FIAT_DEPOSIT_WINDOW_MINUTES` (default 30) although PAJ keeps it open 72 hours, so a late transfer still completes: a provider report moves an expired order forward.
- `bank-send-routing.service.ts`: picks each Consumer's bank-send partner. Ids in `FIAT_PAJ_PAYOUT_TESTERS` (or everyone, with `*`) send through PAJ; the rest stay on Paycrest. `GET /fiat/bank-send-route` tells the app which route to quote, the payout bank list, suggestions and name check follow the same partner (each accepts only its own bank codes), and a quote for `paj:usdc-ngn` from anyone else is refused.
- `providers/paj-fiat.provider.ts` (`paj:usdc-ngn`): bank sends for testers. A quote fixes what the recipient gets (`side: "credit"`, whole naira, ₦1,000 minimum) at PAJ's business off-ramp rate. Creating the order sends the bank code, account number and narration to PAJ, which checks the account with the bank, and returns a Solana deposit address and the exact USDC. The app pays that address with the ordinary signed transfer, so the spending limit, approval signer and presence proof all apply. PAJ prices the payout again when the USDC lands, but its rates move hourly and the app pays within seconds. A deposit more than 2% (or 0.50 USDC) above the quote is refused before anything is sent. The app shows the order for 20 minutes because PAJ may lend an unfunded address to another order after two hours. PAJ has no refunds: a payout stuck in `ERROR` reads as `needs_attention` and is settled by PAJ support. Bank codes are PAJ's NIP codes; `providers/paj-payout-banks.service.ts` serves the bank list, NUBAN suggestions and the name check (PAJ has no bare lookup, so it registers the account, which is idempotent).
- `providers/paycrest/` (`paycrest:usdc-ngn`): bank sends for everyone not on PAJ; `paycrest-payout-banks.service.ts` serves its bank list and name check with Paycrest's letter codes. A quote fixes what the recipient gets (`side: "credit"`). Creating the order resolves the account holder, opens a Paycrest order refunding to the vault, and returns the order's Solana deposit address and the exact USDC, fee included. The app then pays that address with the ordinary signed transfer, so the existing spending limit, approval signer and presence proof all apply. Fees above the larger of 5% or 0.50 USDC are refused.
- `verification/`: PAJ BVN verification (consent text, BVN, WhatsApp code to the BVN phone). PAJ no longer serves consent text, so the wording lives in `verification.service.ts`. The BVN and code are never stored or logged; only our `externalUserId` pseudonym and the outcome are. A Consumer who is not verified may move up to `FIAT_UNVERIFIED_LIMIT_NAIRA` (default ₦50,000) per order and across any 24 hours; anything more returns `VERIFICATION_REQUIRED`. A verified Consumer may move up to `FIAT_VERIFIED_LIMIT_NAIRA` (default ₦5,000,000) the same way; anything more returns `LIMIT_REACHED`, and so does an unverified amount that verifying would not cover. Both are PAJ's tiers, confirmed with PAJ on 2026-11-30. Adding and sending are counted apart. `GET /fiat/limits` returns the cap that applies now (`limitMinor`) and both caps. The `externalUserId` is passed to PAJ on deposits for verified Consumers; PAJ refuses an order naming someone it has not verified.
- `fiat-webhook.controller.ts`: `POST /webhooks/fiat/paj/orders/:orderId/:token`, `/webhooks/fiat/paj/kyc` and `/webhooks/fiat/paycrest`. Bank sends use the same per-order PAJ URL as deposits. A delivery only triggers an authenticated re-read of the order or customer; the body is never trusted as state. Reads of live orders also poll the provider, at most every 10 seconds per order. `FiatService.recheckOpenOrders` covers the orders nobody is looking at: once an hour it re-reads open orders from their provider, and logs `fiat.unfinished` with the order id and provider reference for any still not done after an hour.

### PAJ callbacks are not signature-checked yet

PAJ signs v2 webhooks (`X-PAJ-Timestamp` and `X-PAJ-Signature: v1=<HMAC-SHA256>` keyed by a per-API-key `whsec_` secret), but we have no usable secret from PAJ yet, so the consumer ramps follow Fliq's approach instead:

- Each deposit order is created with its own `webhookURL`: `{FIAT_WEBHOOK_BASE_URL}/webhooks/fiat/paj/orders/{orderId}/{token}`. The token is an HMAC of the order id under `FIAT_WEBHOOK_TOKEN_SECRET` (falling back to `JWT_SECRET`), so nothing is stored and the app never sees it. A wrong token gets 404.
- The KYC callback URL is set once per API key, so it carries no token. It is acted on only when its `externalUserId` matches a verification we already hold, a server-side pseudonym. The status then comes from `GET /pub/v2/customers/{externalUserId}`, never the body.

When PAJ provides the webhook secret, add `X-PAJ-Signature` verification to both PAJ routes (`PajClient.verifyWebhookSignature` already implements it for merchant settlement) on top of these checks. Rotating `FIAT_WEBHOOK_TOKEN_SECRET` invalidates callback URLs for orders already open; polling still completes them.

To go live: set `PAJ_API_KEY` and `FIAT_WEBHOOK_BASE_URL` (`PAJ_WEBHOOK_SECRET` is not used by the consumer ramps yet); set `FIAT_ENABLED_PROVIDERS=paj,paycrest` and `FIAT_PRODUCTION_PROVIDERS=paj,paycrest` (Paycrest needs its key, secret and dashboard webhook at `/webhooks/fiat/paycrest`); list the tester ids in `FIAT_PAJ_PAYOUT_TESTERS`, and to open PAJ sends to everyone set it to `*`, then drop `paycrest` once its orders are settled; PAJ enabled KYC for the business on 2026-11-30; ask them to set its `kycWebhookURL` to `/webhooks/fiat/paj/kyc`; apply migration `0065_fiat_verifications`.

## Named naira accounts at PAJ

`named-accounts/` gives a verified Consumer their own permanent naira account at PAJ, in their verified name, that anyone can pay into by bank transfer. It sits beside the one-off deposits above, which stay as they are. Only the Consumer ids in `FIAT_NAMED_ACCOUNTS_TESTERS` are offered one (`*` offers it to everyone, empty to nobody). An account already open is still kept up to date if its owner is taken off the list, but not while the list is empty.

PAJ holds the money as naira, which is never counted as Balance. It becomes USDC in the Consumer's vault in two ways:

- **As it arrives**, when the Consumer turned auto-convert on. PAJ does this itself: `conversion: { enabled, chain, mint, recipient }` goes with the call that opens the account, and a `PUT` changes it later. The recipient is always the vault, read from our own records at that moment. It applies only to deposits from then on. PAJ's setting is checked against the stored choice on every account read and put right if they differ. Each payment converted this way counts towards the daily allowance for adding naira. PAJ converts a payment as it lands and knows nothing of that allowance, so once it is used up PAJ is told to stop, later payments stay naira, and auto-convert resumes when there is room again. The payment that crosses the limit, and any that land before PAJ is told, are still converted.
- **When they ask**, for naira already held. PAJ has no call for that, so `NamedAccountConversionsService` opens an ordinary `paj:ngn-usdc` order for the Consumer and pays its bank account with a withdrawal from theirs. It moves all it can: whole naira after PAJ's flat withdrawal fee, up to the largest order and what is left of the daily allowance, and never naira PAJ is already converting.

A conversion is one row in `fiat_named_account_conversions`, and an account can have only one under way. `opening` has sent no money, so it can be given up. `paying` may have: if PAJ's answer is lost, the next read or the hourly pass repeats the request under the same idempotency key, which returns the first withdrawal if there was one. It does that only while the order's window is open. After that it looks for the withdrawal in PAJ's payment list, and marks the conversion `failed` if it is not there. A refusal, or a withdrawal the bank fails or reverses, also marks it `failed` and expires the order, so the allowance is free again. The order carries `paidFrom: 'naira_account'` and is left out of `GET /fiat/orders`, so the app never asks the Consumer to pay it.

PAJ's docs say a withdrawal must go to an account in the customer's own name. Its founder told ours that this is not enforced, and paying an order's account depends on that. If PAJ does refuse, the naira stays where it is and the app says so. Try one small conversion for real before switching this on.

- `GET /fiat/named-account` returns whether the feature is on, whether the Consumer is verified, and their account with PAJ's latest balance (re-read when the stored one is over 30 seconds old). `POST /fiat/named-account` opens it, and needs PAJ verification (`VERIFICATION_REQUIRED` otherwise). PAJ's open call is idempotent: a 409, a 5xx or a timeout leaves the row `opening`, and the next read or the hourly pass finishes it. Any other 4xx is a refusal that a retry would not change, so the row is removed and PAJ is asked again only when the Consumer taps Create again (a 403 asks them to verify, anything else is `NAMED_ACCOUNT_OPEN_REFUSED`).
- `POST` and `PATCH /fiat/named-account` take `{ autoConvert }`, the Consumer's choice to have naira turned into dollars as it arrives. `POST` sets it only while the account is new or still `opening`; after that it changes through `PATCH`, which saves it only once PAJ has taken it. `POST /fiat/named-account/convert` moves the naira already held.
- All four return the same view: the account, its latest 20 payments, `verified`, `available` and `convertAvailable`. On the account, `convertibleMinor` is what a convert would move now (null when it can't) and `movingMinor` is naira on its way to dollars.
- Each movement is one row in Activity. A converted deposit carries its dollars and the `signature` of the transfer that brought them, so the app leaves that transfer out. The debit PAJ makes to pay for its own conversion is recorded but not returned. A conversion the Consumer asked for is a debit with `conversion: true`, and stays `pending` until the dollars arrive.
- Amounts are stored in kobo. `fiat_named_accounts` keeps the account and PAJ's figures; `fiat_named_account_entries` keeps each payment in or out, keyed by PAJ's transaction id, so the same payment is recorded once however often it is reported.
- `POST /webhooks/fiat/paj/payments` is the API key's `paymentWebhookURL`. Deliveries are checked with `X-PAJ-Signature` against `PAJ_WEBHOOK_SECRET` and a five-minute timestamp window. A `virtual_account.*` event only names whose account to read again and which payment to look for: it is looked for in the minute around the time held for it here, or the time the webhook gives if it is new, and newest first if neither finds it, so a reversal of an older withdrawal is found however far back it is. The payments come from PAJ's transaction list and the balance from its account read, never from the body. Settled payments, which have no `event`, are skipped.
- PAJ retries a delivery only five times, so `NamedAccountsService.scheduledCatchUp` reads every open account once an hour, 500 at a time in id order until none are left. For each it reads every payment from a week before its last complete pass, or from the oldest payment still pending here if that is older, up to a fixed end, so a status change in that time is picked up. A range longer than 20 pages carries on from the next page an hour later, and the fixed end keeps the pages from shifting as new payments arrive. An account PAJ no longer returns is marked `closed`; PAJ cannot reopen one through the API.

To switch it on: set `PAJ_WEBHOOK_SECRET` from the `webhookSecret` that `PATCH /pub/v2/webhook` returns when setting `paymentWebhookURL` to `{FIAT_WEBHOOK_BASE_URL}/webhooks/fiat/paj/payments`, apply migrations `0085_named_accounts`, `0086_named_account_auto_convert` and `0087_named_account_conversions`, then list the tester ids in `FIAT_NAMED_ACCOUNTS_TESTERS`, or set it to `*` to open it to everyone. That variable is the only switch.

Mobile: Receive → Fiat opens `app/add-naira.tsx`, or asks between that and the Consumer's own account once named accounts are offered. The named account lives in the Account details sheet (`BankDetailsSheet` and `NamedAccountPanel`), opened from Home's bank icon; Send → To bank account uses the payout bank list and a review step; `app/verify-identity.tsx` handles the BVN check. `EXPO_PUBLIC_SEED_DEMO=true` drives all of them against `utils/devSeedFiat.ts` (demo code `1234`).
