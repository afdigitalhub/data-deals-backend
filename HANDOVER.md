# AIG Data Solution - Developer Handover

Client: Mohammed Shaibu / Ibrahim ("Allah Is Great Data Solution", AIG Data). Built for Adonle Fameye. Ghana data, airtime, result checkers, AFA, ECG and water bills, agents and sub-agents with their own stores.
Do not redesign. Keep the current direction: premium green `#0D4F38` + yellow `#FFC800`, Poppins, simple plain-English wording, every feature visibly reachable.

## 1. Where everything is
- Repo: GitHub `afdigitalhub/data-deals-backend`, branch **`aigdata`** (this is the live branch; Render auto-deploys it in ~60-100 s).
- Hosting: Render web service `aig-data-solution` (id `srv-dcitshegekts73837mi0`, free plan; the client pays about $7/month to avoid sleeping). Live: https://aigdatasolution.com (fallback https://aig-data-solution.onrender.com).
- Database: Neon Postgres project `aig-data-solution` (id `soft-unit-51148584`).
- Env vars set in Render (values are secrets, never in git): ALLOWED_ORIGINS, APP_SECRET, DATABASE_URL, DATASIKA_API_KEY, DATAMART_API_KEY, NODE_ENV, PUBLIC_BASE_URL. Names of everything supported: `.env.example`.

## 2. Stack and layout
Node 22, TypeScript, PostgreSQL (`pg`), React 19, zod, esbuild (no framework). Single process serves API + website + background jobs.
- `server/` backend: `app.ts` (routes registered here), `routes/*.ts` (API), `services/*.ts` (business logic), `suppliers/adapters.ts` (all supplier integrations), `payments/`, `auth/`, `db/migrations/NNN_*.sql` (001-027, applied automatically at boot), `lib/`, `http/`.
- `web/src/` frontend: `main.tsx` (routes), `pages/` (customer, agent, store), `admin/` (admin app), `components/`, `lib/` (menu, api, formatting), `styles.css`. `web/public/` holds images, icons, manifest.
- `build.mjs`: esbuild. **Server entry points are listed explicitly; a new server module used by tests must be added there.**
- `tests/*.test.mjs` (143 tests), `docs/OPERATING-GUIDE.md`, `docs/SECURITY.md`.
- `npm run typecheck` does NOT cover `web/src`; check the frontend with `node build.mjs`.

## 3. Run it locally
```
npm install            # postinstall builds
cp .env.example .env   # fill DATABASE_URL, APP_SECRET, PUBLIC_BASE_URL (use a local/Neon dev DB)
npm run build && npm start
npm run typecheck
npm test               # needs a Postgres reachable by tests/helpers.mjs (port 5433 locally); ~3 min
```
Tests: `node --test tests/x.test.mjs` for one file. The fake supplier HTTP server in `tests/services.test.mjs` shows the Data Sika response shapes.

## 4. Business logic (key rules)
- Orders: internal states stay (`registering`, `needs_review`...), customers see only **Sending, Delivered, Failed, Unverified**.
- Suppliers (`suppliers/adapters.ts`): outcomes are strictly success | pending | failed | unknown. **Unknown is never auto-retried and never auto-refunded** (goes to Unverified for admin). Routing priority: admin choice > bundle rule > service rule (AIRTIME, EXPRESS, AFA, CHECKER, BILLS) > network rule > default (Admin -> Suppliers & routing).
- Wallet: `wallet_ledger` is append-only; the `wallet_ledger_sign` constraint was redefined in migrations 007, 008, 010, 025 and must keep every type (purchase, refund, agent_fee, reward, reward_reversal, sale_profit, sub_profit...). Money moves exactly once each way.
- Agents/sub-agents: agent cost = admin per-bundle agent price, else retail minus default discount (5 %, Settings). Profit is credited on delivery (sale_profit to seller, sub_profit to parent) and reversed on refund. Withdrawals: min GHS 10 (changeable), max setting, amount reserved on request, admin marks paid (MoMo transaction ID) or rejects.
- Services (`services/serviceorders.ts`, `routes/services.ts`, `web/src/pages/services.tsx`, `web/src/admin/services.tsx`): result checkers, AFA, ECG electricity, Ghana Water via Data Sika. Paid from the wallet. Price = supplier cost + admin markup (checker default GHS 2, AFA GHS 3) or bill amount + fee (default GHS 1). Failed -> automatic refund. ECG token can arrive later; a poller fetches it for 2 hours. Settings in `settings.services`.
- Rewards: spin and win, promo codes, free data codes, claims. Claims and free codes only work for numbers that have received a bundle from us.
- Admin tools: Report to supplier (complaints), profit and payouts, Hold list, routing, homepage banner (also shown on the customer dashboard), command center, audit log.

## 5. Status
### Completed and live (branch aigdata)
Storefront, wallet, checkout, tracking (order number or phone), agent and sub-agent stores, profit and withdrawals pages, per-service supplier routing, Report to supplier, 4 statuses, result checkers, AFA, ECG, Ghana Water, Get-the-app page, delivery-time display (live or fixed), search by phone/order with placed and delivered times, Refer and earn explainer after payment, Saved numbers tab removed, homepage flyer shown on the dashboard, greeting fix (Good night after midnight). DataMart key replaced with Mohammed's personal-account key.

### Added since the first handover
Brevo email (forgot password works; `BREVO_API_KEY` + `EMAIL_FROM` set in Render), phone push notifications (VAPID keys set in Render; card on dashboard and /notifications), withdrawal PIN or emailed code for agents and sub-agents (migration 027, `server/services/withdrawsecurity.ts`), admin can edit agent email / store name / reset PIN (Admin -> agent -> Change details), Products page sets customer and agent price together, admin alert emails accept up to 5 addresses (currently the two owners), Refer & earn card after payment, homepage flyer on the dashboard.

### In progress / waiting on others
- **Paystack live key**: not set, so card and MoMo are off (`not_configured`); wallet payments work. Needs `PAYSTACK_SECRET_KEY` and the webhook `<PUBLIC_BASE_URL>/api/webhooks/paystack`.
- **DataBoss supplier**: key received but there is no API guide; do NOT add it as a `datamart:` supplier without docs. Client chatted them and is waiting.
- **MTN Express**: shown as "Soon" in `web/src/lib/menu.ts` (`COMING_SOON`); needs a supplier guide.
- DataSika wallet must be funded; first real small test of each service by the client; release test order AIGDEYAZH5 in Admin -> Orders.
- Point/verify the domain aigdatasolution.com.

### Remaining / not built
TV subscriptions, SMS service, MTN Express, DataBoss, automatic MoMo payouts (needs Paystack), SMS/email password reset beyond Resend, checkers/AFA/bills sold from agent stores, guest (no-login) bill payment.

### Known limits
Sub-agents cannot recruit; failed free-code orders have no automatic refund; checkout "Verified" wording still says "received bundles from us before"; Render free plan sleeps when idle.

## 6. How to continue
1. Clone, checkout `aigdata`, `npm install`, run typecheck + `node build.mjs` + tests before and after each change.
2. Add DB changes only as a new migration `027_*.sql` (never edit applied ones). Add settings through `server/services/settings.ts` (zod schema + default) and expose in an admin page.
3. New supplier = new adapter in `suppliers/adapters.ts` with the strict outcome mapping, then a fake-server test like `tests/services.test.mjs`.
4. Push to `aigdata`; confirm the Render deploy is `live` and watch logs. Never commit secrets; secrets only in Render env vars.
5. Communication style with the client: short, plain English, no jargon, copy-paste ready messages.
