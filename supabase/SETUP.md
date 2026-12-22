# Supabase setup for ShePlates V4

## V4 required upgrade

Run `supabase/V4_UPGRADE.sql` after the V3 migrations. It adds durable vendor-verification notifications, customer address book, storefront/POS, cart, delivery tracking, tickets and communication outbox RLS. Operations verification will fail safely until this upgrade is applied because the UI now calls `review_vendor_and_notify` instead of issuing a non-atomic vendor update.

## Sensitive ticket approval workflow

After applying `V4_UPGRADE.sql` and the staff-access migrations (including `V9_33_STAFF_ACCESS.sql`), apply the ticket migrations in Supabase SQL Editor, then deploy the application. For a project that has not applied these ticket migrations, run `20261208000100_sensitive_ticket_approval.sql` through `20261208000600_timestamp_ticket_numbers.sql` in order. If migrations 0001–0005 are already applied, run only 0006. Migration 0001 adds the approval workflow and role-checked RPCs. Migration 0002 separates Operations’ private proposal from Admin’s final public resolution and restricts proposal reads to Admin. Migration 0003 removes the Internal Review stage. Migration 0004 makes rejection feedback visible to the ticket creator/vendor owner as well as authorized staff. Migration 0005 makes Admin rejection final, so tickets cannot be revised or resubmitted by Operations. Migration 0006 converts existing display numbers using each ticket’s creation time in IST and generates future numbers on the database in `TKT-DD_MM_YYYY_HH_MM_SS` format, appending `_01`, `_02`, etc. for tickets created in the same second. It changes only `ticket_number`; ticket UUIDs and relationships remain unchanged. Operations cannot directly update ticket rows or resolve sensitive tickets without Admin approval.

## Vendor order SLAs

After V4, staff access, and the commerce prerequisite migrations are applied—including `20261026000300_add_delivered_order_status.sql`, `20261026000400_third_party_delivery.sql`, `20261102000100_vendor_delivery_slots.sql`, `20261118000100_fix_third_party_delivery_guard.sql`, and `20261124000100_pickup_and_vendor_delivery_verification.sql`—apply `supabase/migrations/20261208000700_vendor_order_slas.sql` followed by `supabase/migrations/20261209000100_order_sla_escalations_and_resolution.sql` in Supabase SQL Editor, then deploy the application. It creates durable, idempotent SLA alerts, automatic milestone-completion resolution, Operations-to-Admin SLA escalation tracking (`order_sla_escalations` and `order_sla_escalation_messages`), and Admin-to-vendor follow-up, and adds `Order Completed` for verified self-pickup and third-party handover orders. The database continues to keep vendor-delivered orders at `Delivered`; pickup history records whether the customer or a third party collected the order. Paid orders remain Scheduled until the vendor accepts them, so the 10-minute acceptance reminder measures an actual vendor action.

Set `CRON_SECRET` as a server-only environment variable in the deployment and use the same value in the Vercel project. The cron endpoint is `/api/cron/order-sla`; `vercel.json` runs it every minute. The endpoint refuses requests if the secret is missing or incorrect. Ensure the Vercel plan supports minute-level Cron Jobs. The job checks IST delivery-slot times, sends one in-app reminder to Operations and the vendor per missed milestone, and notifies Admin so they can send an in-app vendor follow-up from **Super Admin → Order SLA dashboard**. Operations can monitor open and resolved alerts from **Operations → Order SLA dashboard** but cannot message vendors there. The dashboard does not change order statuses automatically.

## V3.3 shared marketplace visibility fix

After the earlier SQL files, run `supabase/V3_3_MARKETPLACE_VISIBILITY_FIX.sql` in Supabase SQL Editor. This is required for V3.3. It adds the server-side nearby-products function, an eligibility diagnostic, exact pack metadata, and repairs `marketplace_visible` for already verified active vendors.

V3.3 removes the live-mode dependency on shared browser storage for the vendor-to-customer hand-off. Vendor products, Operations verification, daily store controls and the customer catalogue now use Supabase. The customer Refresh button re-runs the radius match against current database state.

## V3.2 map and pack-size update

No additional SQL migration is required if `V3_UPGRADE.sql` has already succeeded. V3.2 uses the existing customer/vendor latitude, longitude and radius columns. In live mode, saving a customer delivery pin upserts `customer_preferences`, while saving the vendor store pin updates the owned `vendors` row under existing RLS.

The browser must allow precise location for `http://localhost:5173`. If permission was previously blocked in Chrome, click the location icon beside the address bar, allow Location, reload, and choose **Use my actual GPS location**.

## Third-party delivery

For an existing Supabase project, manually apply `supabase/migrations/20261026000300_add_delivered_order_status.sql` and then `supabase/migrations/20261026000400_third_party_delivery.sql` after the existing commerce schema upgrades, then deploy the application code. For a fresh project, run `supabase/schema.sql` and the normal upgrades first, then apply these two migrations in order. The app does not apply or deploy migrations automatically.

The migration adds the third-party fulfilment method, party-scoped delivery requests, secure accept/issue/verify RPCs, and a database guard against marking an order delivered without successful code verification. Verification codes are generated by the authenticated server route, returned only to the requesting customer, stored only as a keyed hash, expire after 30 minutes, and are limited to five issues and five failed attempts per request. Third-party plans are one-time only; recurring delivery dates require a separate request and code per order.

## Existing V2.1 project

You already ran `supabase/schema.sql` and created the five users. In Supabase **SQL Editor**, run:

1. `supabase/V3_UPGRADE.sql`
2. `supabase/V3_3_MARKETPLACE_VISIBILITY_FIX.sql`
3. `supabase/V4_UPGRADE.sql`
4. `supabase/V3_RESET_TEST_DATA.sql` if you want the requested clean test environment

The reset file retains `auth.users` and `public.profiles`, but removes vendor, product, quote, schedule, order, notification and audit records.

Run the updated identity script afterward:

```powershell
npm run supabase:create-users
```

The V3 script is idempotent and creates/updates identities only. It does not seed vendors or business data.

If the customer and vendor identities already work and you want to create/reset only the staff credentials, run:

```powershell
npm run supabase:create-staff-users
```

That command touches only `operations@sheplates.demo` and `admin@sheplates.demo`. It deliberately creates both users with harmless customer metadata first, then assigns the protected staff role in `public.profiles` through the service-role client. It does not modify `customer@sheplates.demo`, `vendor@sheplates.demo`, or `newvendor@sheplates.demo`.

## New Supabase project

For a new project, run in this order:

1. `supabase/schema.sql`
2. `supabase/V3_UPGRADE.sql`
3. `supabase/V3_3_MARKETPLACE_VISIBILITY_FIX.sql`
4. `supabase/V4_UPGRADE.sql`
5. Apply the existing staff-access and commerce migrations, including vendor delivery slots, third-party delivery, and pickup verification.
6. Apply ticket migrations `20261208000100_sensitive_ticket_approval.sql` through `20261208000600_timestamp_ticket_numbers.sql` in order.
7. Apply `20261208000700_vendor_order_slas.sql`, then `20261209000100_order_sla_escalations_and_resolution.sql` and `20261209000200_p0_vendor_cover_image.sql`.
8. Apply `20261210000100_vendor_onboarding_enhancements.sql` followed by `20261210000200_vendor_onboarding_brief_extras.sql`, after the vendor onboarding flow and email outbox migrations.
9. Apply `20261211000100_ticket_two_way_chat.sql`, `20261211000150_weekly_plan_cuisine_health_tags.sql` (after `20261108000100_home_weekly_menu.sql`), `20261211000200_p0_email_payment_activation_images.sql`, `20261211000300_fail_closed_staff_rpc_authorization.sql`, `20261217000100_same_day_order_scheduling.sql`, `20261217000200_city_wide_brands.sql`, `20261217000100_food_drop_limits_and_payment_stock.sql`, and `20261218000100_food_brand_updates.sql`.
10. `npm run supabase:create-users`

## Environment

Create `.env.local` in the extracted project root:

```dotenv
NEXT_PUBLIC_DEMO_MODE=false
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=YOUR_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVER_ONLY_SERVICE_ROLE_KEY
CRON_SECRET=YOUR_SERVER_ONLY_CRON_SECRET
URUV_API_KEY=YOUR_URUV_KEY
AI_MODEL=uruv-light
```

Never expose the service-role key through a variable beginning with `NEXT_PUBLIC_`.

## What V3 adds

- customer food/location preferences
- category-specific product quantities and nutrition
- recurring future product schedules
- daily vendor radius/open/delivery/pickup controls
- vendor delivery staff and per-order assignments
- in-app notifications and Web Push subscriptions
- private She Agent conversations/messages
- Operations-assisted vendor inserts
- RLS-aware marketplace nutrition RPC

## What V4 adds

- durable, recipient-owned verification notifications and audit
- editable customer phone/address records
- vendor logos, banners and multiple POS/outlets
- human-confirmed carts and line items
- delivery tracking events visible only to the order parties
- support tickets/messages scoped to creator, owning vendor and Operations/Admin
- WhatsApp/push/in-app communication outbox
- schedule reminder and cancellation-fee metadata

## Vendor created by Operations is not visible

Use this exact sequence:

1. In Operations → Vendor onboarding, assign the business to `vendor@sheplates.demo` or `newvendor@sheplates.demo`.
2. In Operations → Verification, mark the business Verified.
3. Sign in with that exact vendor email, open the store for today, and add a product with stock above zero.
4. Keep the product Active. The catalogue readiness chips must all be green.
5. The customer must have a detected/selected location inside the vendor's service radius.

In local demo mode, use the same browser profile because the role hand-off is stored in shared browser storage. In live mode, V3.3 reads the vendor/customer discovery hand-off from Supabase, so separate browser profiles can test it after the V3.3 migration is applied.

## RLS verification matrix

Use separate browser profiles or incognito sessions with live Supabase mode.

1. Customer A cannot read Customer B preferences, schedules, orders or notifications.
2. Vendor A cannot read/update Vendor B profile, documents, catalogue, staff, assignments, orders or agent history.
3. Vendor A cannot see Vendor B's sealed quotation.
4. A customer cannot access vendor base prices or operational percentages through marketplace/quote RPCs.
5. A customer can schedule only an active item belonging to a verified, active, marketplace-visible, open vendor.
6. Only Operations/Admin can verify vendors or manage item markups.
7. Operations/Admin can inspect platform operations; public signup cannot self-assign either role.
8. Agent conversations remain owned by the actor even when the actor has a staff role.
9. Notification creation is server-side; recipients can only read/mark their own notifications.
10. Payment reversal creation and final cancellation decisions remain Operations/Admin actions.
11. Ticket authors and vendor owners cannot read tickets belonging to another account.
12. Delivery coordinates are readable only by the customer, fulfilling vendor, Operations or Admin.
13. Operations cannot resolve a sensitive ticket directly; Admin approval is required. Admin rejection is final and visible to Operations and the ticket creator/vendor.
14. Only Admin can read Operations’ proposed resolution; Operations and the ticket creator cannot access it. Rejection remarks are visible to Operations/Admin with ticket access and the ticket creator/vendor owner. After approval, the Admin’s final resolution message is visible to Operations and the ticket creator.

## Mobile push boundary

The PWA manifest, service worker, `push_subscriptions` table and notification UI are included. True background delivery to a phone additionally needs HTTPS, VAPID public/private keys, a subscription API and a server-side sender/queue. Keep the VAPID private key server-only.