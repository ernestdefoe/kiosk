# Threat model: Kiosk (ernestdefoe/kiosk)

## What this project does
Kiosk is a Flarum 2 extension that sells things on a forum. The admin makes products. Each product unlocks one or more items (a group, a tag, a single discussion, posting or bump credits in a tag, tips, "no ads", or an unlock type another extension registers) at one or more prices (renewing, one-time, set time, pay what you want, team seats). Buying creates a purchase (`kiosk_purchases`). A verified payment creates entitlements (`kiosk_entitlements`). Every gate asks `Service\Access` or `Service\Gate` whether the member holds an item right now. Payment goes through PayPal, Stripe, BTCPay, NOWPayments or a manual bank transfer (src/Provider). With the sellers setting on, members can list their own items and get paid into their own provider accounts (src/Seller). Kiosk also shows admin-made ads.

The extension decides who gets paid content and group permissions. A way to get an entitlement, a group or a paid post without paying is the core risk.

## Where untrusted input enters
- Webhooks: `POST /api/kiosk/webhooks/{provider}` and `/api/kiosk/webhooks/{provider}/{account}` (src/Api/WebhookController.php). Public and CSRF-exempt. Nothing is read until `verify()` passes: Stripe checks `Stripe-Signature` locally with a 300-second window (src/Provider/StripeClient.php verifyWebhook); PayPal asks PayPal's verify-webhook-signature endpoint and requires a `*.paypal.com` cert URL (src/Provider/PayPalClient.php); BTCPay checks `BTCPay-Sig` HMAC-SHA256; NOWPayments checks an HMAC-SHA512 of the re-sorted JSON (src/Provider/NOWPayments.php). Events are deduplicated by the unique (provider, event_id) row. Seller events are prefixed with the account id and rate limited to 60 a minute. A Stripe Connect event naming an `account` is handled as that seller's account.
- Checkout: `POST /api/kiosk/checkout` (src/Service/Checkout.php). The browser sends a price id, a provider, and optional `amount` (pay what you want, checked against the minimum), `coupon`, `giftTo` (a username) and `context`. Amounts come from the price row, not the client. Coupons are reserved and limited to once per member. A free (zero) purchase is allowed for one-time prices only.
- Purchase management: `/api/kiosk/purchases[/{number}]` confirm, cancel, switch, seats add and remove (src/Api/PurchaseController.php, src/Service/Seats.php). Lookups are scoped to the owner or gift giver; another member's number answers "not found".
- Bank transfers (src/Api/Transfer, src/Service/Transfers.php): the payer uploads a proof file and note; the admin or the listing's seller marks it paid or cancels; `GET .../proof` serves the file to payer, seller and admin. Marking paid must never be possible for the payer.
- Member sellers (src/Api/SellingController.php, src/Seller): listings (`name`, `description`, `benefits`, `icon`, `color`, `unlocks`, `prices` in src/Seller/Listings.php), connecting PayPal/NOWPayments keys (sealed with libsodium by src/Seller/Vault.php, key file under storage/), Stripe Connect onboarding redirects, a member-supplied BTCPay server URL, refunds of their own sales, and the `kioskSellerTerms` preference. Listings wait for admin review (`/api/kiosk/admin/listings`).
- Outbound HTTP to a member's BTCPay server: src/Seller/SafeHost.php requires https, a public IP (no private, reserved, CGNAT, mapped IPv6), no redirects, and pins the resolved IP with CURLOPT_RESOLVE. The BTCPay authorize callbacks (`kiosk.btcpay.authorized`, `kiosk.selling.btcpay`) are CSRF-exempt and protected by a one-time, 15-minute state value.
- Ads: `POST /api/kiosk/ads/seen` and `/api/kiosk/ads/{id}/click` take counts from any visitor. Admin ads carry raw HTML that js/src/forum/ads.tsx inserts with innerHTML and re-runs scripts; image ads link only to http(s) URLs.
- Paid content gates: `ScopePostVisibility` hides replies of paid discussions, `Formatter\TeaseContent` renders a locked first post as a plain-text excerpt (a request with no actor is treated as a guest), `DiscussionPolicy` and `TagPolicy` gate replying and tags, `Listener\WithholdPaidPosts` holds back notifications, and `Content\LockedTag` replaces the `/t/{slug}` route.
- Admin routes under `/api/kiosk/admin/*` and the provider setup routes. Every one calls `assertAdmin()` through `Concerns::admin()`.

## Trust boundaries
- Guest → member → moderator → administrator. Guests can browse the store and post to webhooks. Members can buy, gift, tip, bump and (if enabled) sell. The `kiosk.readPaid` permission (Moderators by default) reads paid content. Only administrators manage products, coupons, ads, refunds, grants and provider keys.
- Payment providers are trusted only after their signature checks out. Crypto providers' events are then re-read from the provider API before settling, and every settle compares amount and currency to the purchase.
- A member seller is NOT trusted beyond their own listings. They control their own BTCPay server and signing secrets, so their signed events must only ever settle purchases paid to their own account (`ownPurchases()` in src/Provider/Crypto.php). A seller reaching another seller's or the forum's purchases is a finding.
- Provider secrets (settings ending `_secret`) are hidden from the admin page payload by src/Listener/HideSecrets.php. Bank details reach only an order's buyer.

## Components that matter most / least
- Most: src/Api/WebhookController.php and every provider's `verify()` and `handle()`; src/Service/Checkout.php (amount, coupon, gift and free-purchase rules); src/Service/Fulfilment.php and src/Service/Access.php (entitlements and permission groups); src/Api/Transfer and src/Service/Transfers.php (proof upload type sniffing, who may mark paid); src/Seller (Connect, SafeHost, Vault, Listings ownership through `SellableByMembers::owns`); src/Service/Gate.php, src/Access, src/Formatter/TeaseContent.php.
- Less: ad impression and click counts, currency formatting (src/Service/Currency.php), the store presenter, the Floxum importer console command.
- Out of scope: bugs in Flarum core, Stripe, PayPal, BTCPay or NOWPayments themselves (report upstream), and anything needing shell access.

## How to exercise it
- `ext-test` runs the integration suite (tests/integration, PHPUnit) offline on SQLite. There is no unit suite. Fake providers (tests/integration/FakeStripe.php, FakePayPal.php, FakeCrypto.php) stand in for the real gateways; AbuseTest, AccessTest, GuestTest, BankTransferTest and SellersTest are the closest to attacks.
- `forum-start` serves a Flarum 2 forum with Kiosk enabled at http://127.0.0.1:8080/. Accounts: admin (administrator), mod (Mods group), alice and bob (members), password "password", plus a discussion by alice. There is no network, so real provider calls fail. Use the bank transfer provider (admin enables it) to drive a full purchase offline, and post crafted bodies to the webhook routes to test signature handling. Mail goes to the log.

## How we rate severity
- Critical: a guest or member gains an entitlement, group, paid tag or paid discussion without paying (forged or replayed webhook, amount or currency mismatch accepted, coupon or free-checkout abuse, payer marking their own transfer paid); a seller settling or refunding purchases that are not theirs; code execution; admin takeover; reading other members' purchases, payment proofs or sealed payout secrets at scale.
- High: stored XSS by a member (listing text, seller terms, proof note) that runs for other users or the admin; access to another member's purchase, proof file or bank details; SSRF from the BTCPay server URL to internal addresses; path traversal in proof or ad image storage; paid post content leaking to non-buyers through the API, search, notifications or emails.
- Medium: issues needing an admin or moderator to act on attacker input (for example a listing that misleads the reviewer); CSRF on low-impact member actions; leaking which members bought what; abuse of ad click counts.
- Low: denial of service that needs an admin, rate limits that are loose but bounded, hardening without a demonstrated exploit.
- Administrators are fully trusted. Admin-made HTML ads that run script, granting a product for free, or refunding are by design.

## Anything to leave alone
- Admin ad HTML runs as-is on purpose; only a non-admin path to it is a finding.
- Webhook routes being public and CSRF-exempt is required by the providers; only missing or weak verification is a finding.
- The webhook "last heard from" setting being written on each verified event is intended.
