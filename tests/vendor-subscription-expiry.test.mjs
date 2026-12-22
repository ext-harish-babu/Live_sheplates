import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderEmail } from "../lib/email/templates.ts";
import {
  addBillingCycleMonth,
  computeRemainingSubscriptionDays,
  formatSubscriptionDateDisplay,
  isPaidVendorPlan,
} from "../lib/plans.ts";
import { calculatePlanBilling } from "../lib/vendor-onboarding-config.ts";
import {
  maybeSendSubscriptionRenewalReminderForVendor,
  runVendorSubscriptionExpiryReminders,
} from "../lib/vendor-subscription-expiry.ts";
import { confirmVendorSubscriptionPayment } from "../lib/vendor-subscription-server.ts";
import { resolveNotificationTarget } from "../lib/notification-router.ts";

const root = process.cwd();

test("All four paid vendor plans are covered and billing cycles extend by one month cleanly", () => {
  for (const planCode of ["taster", "crave", "thrive", "crown"]) {
    assert.equal(isPaidVendorPlan(planCode), true);
    const billing = calculatePlanBilling(planCode);
    assert.ok(billing.baseInr > 0 && billing.totalInr > billing.baseInr);
  }

  // Month clamping edge case: Jan 31 -> Feb 28 (non-leap year)
  const jan31 = new Date("2026-01-31T12:00:00Z");
  const feb = addBillingCycleMonth(jan31);
  assert.equal(feb.toISOString().slice(0, 10), "2026-02-28");

  // 3 days remaining check in IST
  const now = new Date("2026-12-14T04:00:00Z"); // 2026-12-14 09:30 IST
  const expiry3Days = "2026-12-17T10:00:00Z"; // 2026-12-17 15:30 IST
  assert.equal(computeRemainingSubscriptionDays(expiry3Days, now), 3);
  assert.equal(computeRemainingSubscriptionDays("2026-12-18T10:00:00Z", now), 4);
  assert.equal(computeRemainingSubscriptionDays("2026-12-16T10:00:00Z", now), 2);
  assert.match(formatSubscriptionDateDisplay(expiry3Days), /17 Dec 2026/);
});

test("Subscription expiry reminder email renders exact subject, wording, summary details, and Renew Subscription link", () => {
  const rendered = renderEmail("vendor_subscription_expiry_reminder", {
    vendorName: "Nila Kitchen",
    planName: "Crown",
    expiryDate: "17 Dec 2026",
    remainingDays: 3,
    renewalAmount: 1178.82,
    renewalAmountDisplay: "₹1178.82 (₹999.00 + 18% GST)",
    paymentLinkUrl: "https://rzp.io/i/renew_crown_123",
  });

  assert.equal(rendered.subject, "Upcoming Subscription Renewal – Sheplates");
  assert.match(rendered.html, /Dear Nila Kitchen,/);
  assert.match(rendered.html, /Your Sheplates <b>Crown<\/b> subscription is due to expire on <b>17 Dec 2026<\/b>, in 3 days\./);
  assert.match(rendered.html, /Kindly renew your subscription before the expiry date to ensure uninterrupted access to your plan benefits and services\./);
  assert.match(rendered.html, /Renew Subscription/);
  assert.match(rendered.html, /https:\/\/rzp\.io\/i\/renew_crown_123/);
  assert.match(rendered.html, /Thank you for being a valued Sheplates partner\./);
  assert.match(rendered.html, /Team Sheplates/);
  assert.match(rendered.text, /Dear Nila Kitchen,/);
  assert.match(rendered.text, /Current Plan: Crown/);
  assert.match(rendered.text, /Remaining Days: 3/);
});

test("Automated reminder notifies once 3 days before expiry via email + in-app notification and skips duplicates or renewed subscriptions", async () => {
  const now = new Date("2026-12-14T04:00:00Z"); // IST 2026-12-14
  const expiry3Days = "2026-12-17T04:00:00Z"; // IST 2026-12-17 (3 days away)
  const insertedNotifications = [];
  const insertedEmails = [];
  const insertedPayments = [];
  const reminderRows = [];
  const vendorUpdates = [];

  const vendorRow = {
    id: "ven-rem-1",
    owner_id: "usr-rem-1",
    name: "Kaveri Home Kitchen",
    subscription_started_at: "2026-11-17T04:00:00Z",
    subscription_expires_at: expiry3Days,
    subscription_reminder_sent_for_expiry: null,
    vendor_plans: { code: "thrive", name: "Thrive" },
  };

  function makeAdminStub(options = {}) {
    return {
      auth: {
        admin: {
          async getUserById() {
            return { data: { user: { email: "kaveri@example.com" } } };
          },
        },
      },
      from(table) {
        const filters = {};
        return {
          select() { return this; },
          eq(col, val) { filters[col] = val; return this; },
          in() { return this; },
          not() { return this; },
          neq() { return this; },
          order() { return this; },
          limit() { return this; },
          async maybeSingle() {
            if (table === "profiles") return { data: { full_name: "Kaveri Devi", phone: "9876543210" }, error: null };
            if (table === "vendor_compliance_profiles") return { data: { business_email: "kaveri.biz@example.com", contact_phone: "9876543210", authorised_rep_name: "Kaveri Devi" }, error: null };
            if (table === "vendor_subscription_reminders") {
              const found = reminderRows.find((r) => r.vendor_id === filters.vendor_id && r.expiry_date === filters.expiry_date);
              return { data: found || null, error: null };
            }
            return { data: null, error: null };
          },
          then(resolve) {
            if (table === "vendors") {
              resolve({ data: [vendorRow], error: null });
              return;
            }
            if (table === "vendor_subscription_payments") {
              if (options.alreadyRenewed && filters.change_type === "renewal" && filters.status === "paid") {
                resolve({ data: [{ id: "pay-ren-done", paid_at: "2026-12-13T10:00:00Z", renewal_for_expires_at: expiry3Days }], error: null });
                return;
              }
              resolve({ data: insertedPayments.filter((p) => !filters.status || p.status === filters.status), error: null });
              return;
            }
            resolve({ data: [], error: null });
          },
          insert(payload) {
            if (table === "vendor_subscription_payments") {
              const row = { id: `pmt-${insertedPayments.length + 1}`, ...payload };
              insertedPayments.push(row);
              return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
            }
            if (table === "vendor_subscription_reminders") {
              const dup = reminderRows.some((r) => r.vendor_id === payload.vendor_id && r.expiry_date === payload.expiry_date);
              if (dup) {
                return { select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate" } }) }) };
              }
              const row = { id: `rem-${reminderRows.length + 1}`, ...payload };
              reminderRows.push(row);
              return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
            }
            if (table === "notifications") {
              insertedNotifications.push(payload);
              return Promise.resolve({ data: payload, error: null });
            }
            if (table === "email_outbox") {
              insertedEmails.push(payload);
              return Promise.resolve({ data: payload, error: null });
            }
            return Promise.resolve({ data: payload, error: null });
          },
          update(payload) {
            if (table === "vendors") vendorUpdates.push(payload);
            return {
              eq() { return this; },
              in() { return this; },
              then(resolve) { resolve({ data: null, error: null }); },
            };
          },
        };
      },
    };
  }

  // Run 1: sends reminder + creates payment link
  const firstRun = await runVendorSubscriptionExpiryReminders(makeAdminStub(), { now });
  assert.equal(firstRun.reminded, 1);
  assert.equal(insertedNotifications.length, 1);
  assert.equal(insertedNotifications[0].kind, "vendor_subscription_renewal");
  assert.equal(insertedNotifications[0].title, "Upcoming Subscription Renewal – Sheplates");
  assert.equal(insertedEmails.length, 1);
  assert.equal(insertedEmails[0].to_email, "kaveri.biz@example.com");
  assert.equal(insertedEmails[0].template, "vendor_subscription_expiry_reminder");
  assert.equal(insertedPayments.length, 1);
  assert.equal(insertedPayments[0].change_type, "renewal");
  assert.equal(insertedPayments[0].total_amount_inr, 942.82);

  // Run 2 (same expiry cycle): prevents duplicate reminder
  const secondRun = await runVendorSubscriptionExpiryReminders(makeAdminStub(), { now });
  assert.equal(secondRun.reminded, 0);
  assert.equal(secondRun.skippedAlreadyReminded, 1);
  assert.equal(insertedNotifications.length, 1);
  assert.equal(insertedEmails.length, 1);

  // Run 3 (different vendor that already renewed before reminder): skips cleanly
  const renewedVendor = { ...vendorRow, id: "ven-rem-2", subscription_reminder_sent_for_expiry: null };
  const thirdRun = await maybeSendSubscriptionRenewalReminderForVendor(makeAdminStub({ alreadyRenewed: true }), renewedVendor, { now });
  assert.equal(thirdRun.status, "skipped_already_renewed");
});

test("Renewal payment confirmation extends validity from existing expiry and resets reminder marker", async () => {
  const existingExpiry = "2026-12-17T04:00:00.000Z";
  const updates = [];
  const notifications = [];

  const adminStub = {
    auth: {
      admin: {
        async getUserById() {
          return { data: { user: { email: "crown@example.com" } } };
        },
      },
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        neq() { return this; },
        in() { return this; },
        limit() { return this; },
        async maybeSingle() {
          if (table === "vendor_subscription_payments") {
            return {
              data: {
                id: "pay-ren-1",
                vendor_id: "ven-crown-1",
                user_id: "usr-crown-1",
                plan_code: "crown",
                previous_plan_code: "crown",
                change_type: "renewal",
                amount_paise: 117882,
                base_amount_inr: 999,
                gst_percent: 18,
                gst_amount_inr: 179.82,
                total_amount_inr: 1178.82,
                status: "pending",
              },
              error: null,
            };
          }
          if (table === "vendor_plans") return { data: { id: "plan-crown", code: "crown" }, error: null };
          if (table === "vendors") {
            return {
              data: {
                name: "Crown Foods",
                subscription_started_at: "2026-11-17T04:00:00.000Z",
                subscription_expires_at: existingExpiry,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        update(payload) {
          updates.push({ table, payload });
          return {
            eq() { return this; },
            neq() { return this; },
            in() { return this; },
            select() { return this; },
            async maybeSingle() {
              return {
                data: {
                  id: "pay-ren-1",
                  ...payload,
                  vendor_id: "ven-crown-1",
                  user_id: "usr-crown-1",
                  plan_code: "crown",
                  change_type: "renewal",
                  base_amount_inr: 999,
                  gst_percent: 18,
                  gst_amount_inr: 179.82,
                  total_amount_inr: 1178.82,
                },
                error: null,
              };
            },
          };
        },
        async insert(payload) {
          if (table === "notifications") notifications.push(payload);
          return { data: payload, error: null };
        },
      };
    },
  };

  const res = await confirmVendorSubscriptionPayment(adminStub, {
    paymentLinkId: "plink_ren_1",
    razorpayPaymentId: "pay_rzp_ren_1",
    amountPaise: 117882,
  });

  assert.equal(res.ok, true);
  assert.equal(res.changeType, "renewal");
  assert.ok(res.subscriptionExpiresAt);
  const expectedMin = addBillingCycleMonth(existingExpiry).getTime();
  assert.ok(new Date(res.subscriptionExpiresAt).getTime() >= expectedMin);

  const vendorUpdate = updates.find((u) => u.table === "vendors");
  assert.equal(vendorUpdate?.payload.subscription_reminder_sent_for_expiry, null);
  assert.ok(vendorUpdate?.payload.subscription_renewed_at);
  assert.ok(notifications.some((n) => n.kind === "vendor_subscription_renewed"));
});

test("Notification routing and UI wire Vendor Subscription Expiry Reminder and Renew Subscription controls", () => {
  const route = resolveNotificationTarget(
    {
      id: "not-1",
      recipient: "vendor@example.com",
      recipientRole: "vendor",
      kind: "vendor_subscription_renewal",
      title: "Upcoming Subscription Renewal – Sheplates",
      body: "Due to expire in 3 days",
      entityType: "vendor_subscription",
      entityId: "ven-1",
    },
    { email: "vendor@example.com", role: "vendor", vendorId: "ven-1" },
  );
  assert.equal(route.view, "Dashboard");

  const v3Ui = fs.readFileSync(path.join(root, "components/sheplates-v3.tsx"), "utf8");
  assert.match(v3Ui, /vendor-subscription-card/);
  assert.match(v3Ui, /Renew Subscription/);
  assert.match(v3Ui, /create_renewal_link/);

  // Guard against React "Rendered fewer hooks than expected" in VendorArea
  const vendorAreaBody = v3Ui.slice(v3Ui.indexOf("function VendorArea("));
  const vendorAreaHeader = vendorAreaBody.slice(0, vendorAreaBody.indexOf('if (active === "Notifications")'));
  assert.match(vendorAreaHeader, /useState/);
  assert.match(vendorAreaHeader, /useCallback/);
  const afterReturn = vendorAreaBody.slice(
    vendorAreaBody.indexOf('if (active === "Notifications")'),
    vendorAreaBody.indexOf('data-testid="vendor-subscription-card"'),
  );
  assert.doesNotMatch(afterReturn, /\b(useState|useEffect|useCallback|useMemo|useRef)\s*\(/);

  const cronRoute = fs.readFileSync(path.join(root, "app/api/cron/subscription-expiry/route.ts"), "utf8");
  assert.match(cronRoute, /runVendorSubscriptionExpiryReminders/);
  assert.match(cronRoute, /x-cron-secret/);

  const sql = fs.readFileSync(path.join(root, "supabase/migrations/20261214000100_vendor_subscription_expiry_reminder.sql"), "utf8");
  assert.match(sql, /subscription_expires_at/);
  assert.match(sql, /vendor_subscription_reminders/);
  assert.match(sql, /uq_vendor_subscription_reminder_cycle/);
});
