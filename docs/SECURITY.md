# Security at AIG Data Solution

What protects the site today, where it lives in the code, and what the owner should set in Render.
Last reviewed: December 2026 (Stage 5).

## Settings to check in Render

| Setting | What it does |
| --- | --- |
| `APP_SECRET` | Long random value (32+ characters). Signs order links and encrypts two-step secrets. Never share it. |
| `PUBLIC_BASE_URL` | Must start with `https://`. This turns on Secure cookies, HSTS and `upgrade-insecure-requests`. |
| `ADMIN_PATH` | The hidden dashboard address, e.g. `/aig-office-7k2`. Without it, one is derived from `APP_SECRET`. |
| `ADMIN_ALLOWED_IPS` | Optional. Comma-separated IPs or IPv4 ranges (`41.66.0.0/16`). When set, the dashboard and admin API only answer from them. Off by default. |
| Paystack, DataMart, SMS keys | Only ever in environment variables. Never in the database, the code or the admin screens. |

## Browser and transport

- **Security headers on every response** (`server/http/security.ts`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy` that turns off camera, microphone, location, payment, USB and ad topics, `Cross-Origin-Opener-Policy`, and HSTS (2 years) on https.
- **Content Security Policy:**
  - Pages: scripts, fonts, styles and connections only from this site, plus `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'` and `form-action 'self'`.
  - API answers and files: `default-src 'none'`.
  - Fonts are self-hosted, so the site does not depend on Google.
- **Cookies:**
  - The session cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` on https (named `__Host-` there).
  - Team sessions last 12 hours; customer sessions last 30 days.
- **Session rotation:**
  - Every sign-in creates a new token and closes the session it replaces.
  - Logging out revokes the session on the server.
  - Changing a password signs out the other devices.
  - Turning on two-step verification closes the other sessions.

## Requests

- **CSRF:** every request that changes something must be JSON, carry our own `X-Requested-With` header, and (when the browser sends an Origin) come from our own site. A form on another site cannot do any of that. The Paystack webhook is exempt but is signature-checked.
- **Rate limits** (per IP, in memory, `rateLimit(...)` in the routes):

  | Action | Limit |
  | --- | --- |
  | Sign-in | 20 per 15 min, plus 8 per email |
  | Team sign-in | 10 per IP and 5 per email, per 15 min |
  | Two-step codes | 20 per 15 min, and 5 tries per sign-in |
  | Register | 10 per hour |
  | Forgot password | 5 per hour |
  | Reset password | 10 per hour |
  | Number check | 12 per 10 min and 60 per day |
  | Hold check | 20 per 10 min |
  | Promo code attempts | 30 per 10 min |
  | Spin | 30 per 10 min |
  | Wallet top-up start | 10 per 10 min |
  | Checkout | 20 per 10 min |
  | Bulk orders | 10 per 10 min |
  | Order tracking | 15 per 10 min |
  | All API calls | 600 per 5 min |

- **Instant blocking of hackers:** requests no customer ever makes (hunting for WordPress, `.env` files, database dumps, `.php` pages, `../` traversal, SQL injection and script payloads) block the address for 24 hours on the first try. Three different accounts failing to sign in from one address block it for an hour. A blocked address gets nothing, on every page. Owners get a phone alert.
- **Automatic blocking:** an address that runs into the limits above, or sends requests our CSRF guard rejects, earns a strike. Six strikes in ten minutes and it is shut out of the API for 30 minutes, and every owner gets an alert. It resets by itself.
- **Account lockout with back-off** (`server/services/security.ts`):
  - After 5 wrong passwords in a row, the account is locked for 15 minutes, then 30, 60 and so on, up to 16 hours.
  - A correct sign-in or a password reset clears the counter.
  - Unknown emails get the same answer and the same timing as wrong passwords.
- **Passwords:**
  - At least 8 characters, with letters and a number.
  - Checked offline against a list of the most common breached passwords and obvious local words (`server/lib/passwords.ts`). Nothing is sent anywhere.
  - Stored with scrypt and a per-user salt.
- **Two-step verification for the team:**
  - Authenticator codes (TOTP), with the secret encrypted with AES-256-GCM.
  - A code cannot be used twice.
  - 10 single-use backup codes.
  - The owner can require it for every owner and admin.
- **New-device alert:** when a team member signs in from a device not seen before, every owner gets an inbox message and a phone notification, and the alert email is sent if one is set.

## Money and data access

- **Prices:** set on the server only. A total sent by the browser is ignored. Promo codes, rewards, store prices and wallet debits are all worked out on the server, inside the order's transaction.
- **Idempotency:** every checkout, bulk order and top-up has its own key, so a double tap or a replay never charges twice.
- **Wallet:**
  - The ledger is append-only (rows cannot be edited or deleted) and a trigger blocks overdrafts.
  - A bulk order paid from the wallet is one transaction: all orders are placed or none.
- **Access to orders and records (IDOR):**
  - Order pages need the order's own signed token. Account endpoints always filter by the signed-in user.
  - Agent endpoints filter by the agent's own store. Admin endpoints check the role.
  - Tests try reading and changing other people's orders, deposits and bulk batches (`tests/stage5.test.mjs`).
- **Paystack:**
  - Webhooks are verified with HMAC-SHA512 against the secret key. Unsigned or badly signed events are logged and ignored.
  - Each event is processed once (unique by body hash), and the payment is re-checked with Paystack's API before money moves.
- **Uploads** (logo, banner, store logo):
  - PNG, JPG or WebP only. The real file type is checked from its first bytes, not from what the browser claims.
  - Size limits apply. SVG is never accepted.
  - Files are served with `nosniff` and `default-src 'none'`.
- **SQL:** every value goes through parameters (`$1`, `$2`…). The few places that build SQL text only use fixed strings written in the code, never user input.
- **Errors:** users see a short message and a request ID. Stack traces go only to the server log.

## Admin

- **Hidden dashboard:** at `ADMIN_PATH`. Visitors who try `/admin` see "page not found". Signed-in team members are sent on to the hidden address.
- **Audit log:** every admin action is recorded with the person, IP and before/after values. A safety net also logs every successful admin change (method and path) that has no specific entry. The log cannot be edited or deleted.
- **Optional IP allow-list:** set with `ADMIN_ALLOWED_IPS`.

## Dependencies

`npm audit` (December 2026) reports two issues, neither of which can be fixed without a breaking upgrade:

- **zod 3.x (high):** memory use when validating very large collections. We are not exposed: request bodies are capped at 100 KB (1.2 MB for image uploads), and every list in our schemas has a small maximum. Planned: move to zod 4.
- **esbuild (low):** only affects its development server on Windows, which we do not use.

## Known limits

- Rate limits are counted in memory per server. With more than one server, use a shared store (Redis) instead.
- Client IP addresses come from the hosting proxy's headers. The IP allow-list and IP limits are only as trustworthy as those headers. Render's edge overwrites them, but double-check this if the hosting setup changes.
