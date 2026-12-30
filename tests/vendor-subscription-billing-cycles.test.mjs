import { offerEnd, offerError } from "../lib/subscription-offers.ts";
import { offerAction, onboardingOffer } from "../lib/subscription-offers-server.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  SUBSCRIPTION_GRACE_PERIOD_DAYS,
  SUBSCRIPTION_REMINDER_INTERVALS,
  BILLING_CYCLES,
  addBillingCycleDuration,
  addBillingCycleMonth,
  computeGracePeriodEndIso,
  computeRemainingGraceDays,
  computeSubscriptionPeriod,
  deriveVendorSubscriptionStatus,
  getBillingCycleMeta,
  isVendorSubscriptionCustomerBlocked,
  normalizeBillingCycle,
} from "../lib/plans.ts";
import {
  buildFilledAgreement,
  calculatePlanBilling,
  computeCyclePricing,
  getConfigurablePlans,
  resolvePlanCyclePrices,
} from "../lib/vendor-onboarding-config.ts";
import {
  applyDueScheduledPlanChanges,
  confirmVendorSubscriptionPayment,
  startExemptTasterMonth,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayPaymentLinkSignature,
} from "../lib/vendor-subscription-server.ts";
import crypto from "node:crypto";
import {
  ensureVendorRenewalPaymentLink,
  maybeSendSubscriptionRenewalReminderForVendor,
  runVendorSubscriptionLifecycle,
} from "../lib/vendor-subscription-expiry.ts";
import { assertVendorSubscriptionAllowsCustomerOrders } from "../lib/vendor-subscription-guard.ts";
import { PAYMENT_LINK_VALIDITY_HOURS } from "../lib/payment-link-expiry.ts";
import {
  SUBSCRIPTION_GST_RATE,
  calculateSubscriptionChangePreview,
  calculateSubscriptionPrice,
  inrToPaise,
  roundCurrency,
} from "../lib/billing.ts";
import {
  buildMonthlyMigrationReport,
  confirmVendorSubscriptionMigrationDates,
} from "../lib/vendor-subscription-migration.ts";

const ROOT = process.cwd();

/** Minimal in-memory Supabase Admin query mock for unit-testing subscription server flows. */
function createMockAdmin(seed = {}) {
  const tables = {
    vendor_plans: seed.vendor_plans ? [...seed.vendor_plans] : [
      { id: "p1", code: "taster", name: "Taster", monthly_price: 499, quarterly_price: 1399, half_yearly_price: 2699, yearly_price: 4999, gst_percent: 18, active: true },
      { id: "p2", code: "crave", name: "Crave", monthly_price: 699, quarterly_price: 1899, half_yearly_price: 3599, yearly_price: 6799, gst_percent: 18, active: true },
      { id: "p3", code: "thrive", name: "Thrive", monthly_price: 799, quarterly_price: 2199, half_yearly_price: 4199, yearly_price: 7999, gst_percent: 18, active: true },
      { id: "p4", code: "crown", name: "Crown", monthly_price: 999, quarterly_price: 2799, half_yearly_price: 5299, yearly_price: 9999, gst_percent: 18, active: true },
    ],
    vendors: seed.vendors ? [...seed.vendors] : [],
    vendor_menu_items: seed.vendor_menu_items ? [...seed.vendor_menu_items] : [],
    vendor_subscription_offers: seed.vendor_subscription_offers || [],
    vendor_subscription_payments: seed.vendor_subscription_payments ? [...seed.vendor_subscription_payments] : [],
    vendor_plan_changes: seed.vendor_plan_changes ? [...seed.vendor_plan_changes] : [],
    vendor_subscription_reminders: seed.vendor_subscription_reminders ? [...seed.vendor_subscription_reminders] : [],
    vendor_subscription_migration_reviews: seed.vendor_subscription_migration_reviews ? [...seed.vendor_subscription_migration_reviews] : [],
    vendor_onboarding_drafts: seed.vendor_onboarding_drafts ? [...seed.vendor_onboarding_drafts] : [],
    vendor_compliance_profiles: seed.vendor_compliance_profiles ? [...seed.vendor_compliance_profiles] : [],
    profiles: seed.profiles ? [...seed.profiles] : [],
    notifications: seed.notifications ? [...seed.notifications] : [],
    audit_logs: seed.audit_logs ? [...seed.audit_logs] : [],
    email_outbox: seed.email_outbox ? [...seed.email_outbox] : [],
  };
  let seq = 1;

  function makeBuilder(tableName) {
    const rows = tables[tableName] || (tables[tableName] = []);
    let mode = "select";
    let filters = [];
    let pendingPayload = null;
    let orderKey = null;
    let orderAsc = true;
    let limitCount = null;
    let singleMode = null;

    const matches = (row) => filters.every(([op, col, val]) => {
      if (op === "eq") return row[col] === val;
      if (op === "neq") return row[col] !== val;
      if (op === "in") return Array.isArray(val) && val.includes(row[col]);
      if (op === "gt") return String(row[col] || "") > String(val);
      if (op === "not") return val === null ? row[col] !== null && row[col] !== undefined : row[col] !== val;
      return true;
    });

    const execute = async () => {
      if (mode === "insert") {
        const items = Array.isArray(pendingPayload) ? pendingPayload : [pendingPayload];
        const inserted = [];
        for (const item of items) {
          if (tableName === "vendor_subscription_reminders") {
            const intervalKey = item.reminder_interval_days ?? 3;
            const dup = rows.find(
              (r) =>
                r.vendor_id === item.vendor_id &&
                r.expiry_date === item.expiry_date &&
                (r.reminder_interval_days ?? 3) === intervalKey,
            );
            if (dup) {
              return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
            }
          }
          const copy = { id: item.id || `${tableName}_${seq++}`, ...item };
          rows.push(copy);
          inserted.push(copy);
        }
        const out = singleMode === "single" || singleMode === "maybeSingle" ? inserted[0] || null : inserted;
        return { data: out, error: null };
      }
      if (mode === "update") {
        const updated = [];
        for (let i = 0; i < rows.length; i++) {
          if (matches(rows[i])) {
            rows[i] = { ...rows[i], ...pendingPayload };
            updated.push(rows[i]);
          }
        }
        const out = singleMode === "single" || singleMode === "maybeSingle" ? updated[0] || null : updated;
        return { data: out, error: null };
      }
      if (mode === "upsert") {
        const copy = { id: pendingPayload.id || `${tableName}_${seq++}`, ...pendingPayload };
        rows.push(copy);
        return { data: copy, error: null };
      }
      let out = rows.filter(matches);
      if (orderKey) {
        out = [...out].sort((a, b) => {
          const av = String(a[orderKey] ?? "");
          const bv = String(b[orderKey] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) out = out.slice(0, limitCount);
      if (singleMode === "maybeSingle") return { data: out[0] || null, error: null };
      if (singleMode === "single") return out[0] ? { data: out[0], error: null } : { data: null, error: { message: "Not found" } };
      return { data: out, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { mode = "insert"; pendingPayload = payload; return builder; },
      update(payload) { mode = "update"; pendingPayload = payload; return builder; },
      upsert(payload) { mode = "upsert"; pendingPayload = payload; return builder; },
      is(col, val) { return builder.eq(col, val); },
      eq(col, val) { filters.push(["eq", col, val]); return builder; },
      neq(col, val) { filters.push(["neq", col, val]); return builder; },
      in(col, val) { filters.push(["in", col, val]); return builder; },
      gt(col, val) { filters.push(["gt", col, val]); return builder; },
      not(col, _op, val) { filters.push(["not", col, val]); return builder; },
      order(col, opts) { orderKey = col; orderAsc = opts?.ascending !== false; return builder; },
      limit(n) { limitCount = n; return builder; },
      maybeSingle() { singleMode = "maybeSingle"; return execute(); },
      single() { singleMode = "single"; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); },
    };
    return builder;
  }

  return {
    tables,
    from: (tableName) => makeBuilder(tableName),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { email: "vendor@sheplates.test" } }, error: null }),
      },
    },
  };
}

test("supports all four billing cycles with exact metadata and normalization", () => {
  assert.deepEqual(
    BILLING_CYCLES.map((c) => [c.code, c.months]),
    [
      ["monthly", 1],
      ["quarterly", 3],
      ["half_yearly", 6],
      ["yearly", 12],
    ],
  );
  assert.equal(normalizeBillingCycle("Quarterly"), "quarterly");
  assert.equal(normalizeBillingCycle("half-yearly"), "half_yearly");
  assert.equal(normalizeBillingCycle("annual"), "yearly");
  assert.equal(normalizeBillingCycle("unknown"), "monthly");
  assert.equal(getBillingCycleMeta("half_yearly").months, 6);
});

test("calculates independent pricing and savings without hardcoded discounts", () => {
  const customRows = [
    { code: "crave", name: "Crave", monthly_price: 700, quarterly_price: 1800, half_yearly_price: 3600, yearly_price: 8400, gst_percent: 18 },
  ];

  const q = calculatePlanBilling("crave", 18, "quarterly", customRows);
  assert.equal(q.baseInr, 1800);
  assert.equal(q.monthlyEquivalentInr, 2100);
  assert.equal(q.savingsInr, 300);
  assert.equal(q.savingsPercent, 14);
  assert.equal(q.gstInr, 324);
  assert.equal(q.totalInr, 2124);

  const hy = calculatePlanBilling("crave", 18, "half_yearly", customRows);
  assert.equal(hy.baseInr, 3600);
  assert.equal(hy.monthlyEquivalentInr, 4200);
  assert.equal(hy.savingsInr, 600);

  // When Admin sets Yearly = Monthly * 12 (no discount), savings must be 0 — never hardcoded!
  const y = calculatePlanBilling("crave", 18, "yearly", customRows);
  assert.equal(y.baseInr, 8400);
  assert.equal(y.savingsInr, 0);
  assert.equal(y.savingsPercent, 0);

  // Default configurable fallback also derives 3x/6x/12x without inventing fake discounts
  const resolvedDefault = resolvePlanCyclePrices("thrive", null);
  assert.equal(resolvedDefault.quarterly, resolvedDefault.monthly * 3);
  assert.equal(resolvedDefault.half_yearly, resolvedDefault.monthly * 6);
  assert.equal(resolvedDefault.yearly, resolvedDefault.monthly * 12);

  const plans = getConfigurablePlans(18, customRows);
  const crave = plans.find((p) => p.code === "crave");
  assert.equal(crave?.quarterlyPrice, 1800);
  assert.equal(crave?.halfYearlyPrice, 3600);
  assert.equal(crave?.yearlyPrice, 8400);
  assert.equal(computeCyclePricing("crave", "quarterly", 18, customRows).savingsInr, 300);
});

test("H5: lib/billing.ts calculates all 12 plan x billing-cycle combinations (Monthly, Quarterly, Yearly) plus Half-Yearly accurately", () => {
  assert.equal(SUBSCRIPTION_GST_RATE, 18);
  assert.equal(roundCurrency(100.005), 100.01);
  assert.equal(roundCurrency(143.814), 143.81);
  assert.equal(inrToPaise(588.82), 58882);

  // Founder-approved baseline plan prices (Taster: 499, Crave: 699, Thrive: 799, Crown: 999) without unapproved discounts
  const expectedMonthlyBase = { taster: 499, crave: 699, thrive: 799, crown: 999 };
  const requiredCycles = [
    ["monthly", 1],
    ["quarterly", 3],
    ["yearly", 12],
  ];

  // 4 plans × 3 required cycles = 12 combinations
  for (const [planCode, monthlyBase] of Object.entries(expectedMonthlyBase)) {
    for (const [cycle, months] of requiredCycles) {
      const expectedBase = roundCurrency(monthlyBase * months);
      const expectedGst = roundCurrency(expectedBase * 0.18);
      const expectedTotal = roundCurrency(expectedBase + expectedGst);
      const expectedPaise = inrToPaise(expectedTotal);

      const calc = calculateSubscriptionPrice({ planCode, billingCycle: cycle });
      assert.equal(calc.planCode, planCode);
      assert.equal(calc.billingCycle, cycle);
      assert.equal(calc.months, months);
      assert.equal(calc.baseAmountInr, expectedBase);
      assert.equal(calc.gstRatePercent, 18);
      assert.equal(calc.gstAmountInr, expectedGst);
      assert.equal(calc.totalPayableInr, expectedTotal);
      assert.equal(calc.totalPayablePaise, expectedPaise);

      // Frontend wrapper must match backend lib/billing.ts calculation 1:1
      const frontendCalc = calculatePlanBilling(planCode, undefined, cycle);
      assert.equal(frontendCalc.baseInr, calc.baseAmountInr);
      assert.equal(frontendCalc.gstInr, calc.gstAmountInr);
      assert.equal(frontendCalc.totalInr, calc.totalPayableInr);
      assert.equal(frontendCalc.totalPaise, calc.totalPayablePaise);
    }

    // Half-Yearly preservation check across all 4 plans
    const halfYearly = calculateSubscriptionPrice({ planCode, billingCycle: "half_yearly" });
    assert.equal(halfYearly.baseAmountInr, roundCurrency(monthlyBase * 6));
    assert.equal(halfYearly.gstAmountInr, roundCurrency(halfYearly.baseAmountInr * 0.18));
    assert.equal(halfYearly.totalPayableInr, roundCurrency(halfYearly.baseAmountInr + halfYearly.gstAmountInr));
    assert.equal(halfYearly.totalPayablePaise, inrToPaise(halfYearly.totalPayableInr));
  }
});

test("month-end calendar date arithmetic handles clamping safely across all cycles", () => {
  // Non-leap year: Jan 31 + 1 month -> Feb 28
  assert.equal(addBillingCycleMonth("2025-01-31T10:00:00.000Z", 1).toISOString(), "2025-02-28T10:00:00.000Z");
  // Leap year: Jan 31 + 1 month -> Feb 29
  assert.equal(addBillingCycleMonth("2024-01-31T10:00:00.000Z", 1).toISOString(), "2024-02-29T10:00:00.000Z");
  // Nov 30 + quarterly (3 months) -> Feb 28
  assert.equal(addBillingCycleDuration("2024-11-30T08:15:00.000Z", "quarterly").toISOString(), "2025-02-28T08:15:00.000Z");
  // Aug 31 + half_yearly (6 months) -> Feb 28
  assert.equal(addBillingCycleDuration("2024-08-31T08:15:00.000Z", "half_yearly").toISOString(), "2025-02-28T08:15:00.000Z");
  // Feb 29 (leap day) + yearly (12 months) -> Feb 28 next year
  assert.equal(addBillingCycleDuration("2024-02-29T08:15:00.000Z", "yearly").toISOString(), "2025-02-28T08:15:00.000Z");
});

test("period calculation covers new subscription, early renewal extension, and expired renewal restart", () => {
  // New purchase starts on payment date
  const fresh = computeSubscriptionPeriod({
    billingCycle: "quarterly",
    paidAt: "2026-01-15T12:00:00.000Z",
    isRenewal: false,
  });
  assert.equal(fresh.periodStart, "2026-01-15T12:00:00.000Z");
  assert.equal(fresh.periodEnd, "2026-04-15T12:00:00.000Z");

  // Early renewal extends from existing period_end and preserves period_start
  const early = computeSubscriptionPeriod({
    billingCycle: "half_yearly",
    paidAt: "2026-04-12T09:00:00.000Z",
    isRenewal: true,
    existingPeriodStart: "2026-01-15T12:00:00.000Z",
    existingPeriodEnd: "2026-04-15T12:00:00.000Z",
  });
  assert.equal(early.periodStart, "2026-01-15T12:00:00.000Z");
  assert.equal(early.periodEnd, "2026-10-15T12:00:00.000Z");

  // Expired renewal starts fresh from renewal payment date
  const expired = computeSubscriptionPeriod({
    billingCycle: "yearly",
    paidAt: "2026-05-01T14:30:00.000Z",
    isRenewal: true,
    existingPeriodStart: "2026-01-15T12:00:00.000Z",
    existingPeriodEnd: "2026-04-15T12:00:00.000Z",
  });
  assert.equal(expired.periodStart, "2026-05-01T14:30:00.000Z");
  assert.equal(expired.periodEnd, "2027-05-01T14:30:00.000Z");
});

test("confirmVendorSubscriptionPayment handles onboarding, early/expired renewal, failures, and duplicate callbacks idempotently", async () => {
  const admin = createMockAdmin({
    vendors: [
      {
        id: "ven_1",
        owner_id: "usr_1",
        name: "Spice Kitchen",
        onboarding_status: "payment_link_sent",
        operational_status: "inactive",
        verification_status: "verified",
        plan_id: "p2",
        billing_cycle: "quarterly",
        subscription_expires_at: null,
      },
    ],
    vendor_subscription_payments: [
      {
        id: "pmt_1",
        vendor_id: "ven_1",
        user_id: "usr_1",
        plan_code: "crave",
        previous_plan_code: "crave",
        billing_cycle: "quarterly",
        change_type: "onboarding",
        razorpay_order_id: "plink_1",
        payment_link_id: "plink_1",
        payment_reference: "REF-1",
        base_amount_inr: 1899,
        gst_percent: 18,
        gst_amount_inr: 341.82,
        total_amount_inr: 2240.82,
        status: "pending",
        expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
      },
      {
        id: "pmt_failed",
        vendor_id: "ven_1",
        user_id: "usr_1",
        plan_code: "crave",
        billing_cycle: "yearly",
        change_type: "renewal",
        razorpay_order_id: "plink_fail",
        payment_link_id: "plink_fail",
        status: "failed",
      },
    ],
  });

  // 1. Initial onboarding payment verification (Quarterly)
  const res1 = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_1",
    razorpayPaymentId: "pay_ok_1",
  });
  assert.equal(res1.ok, true);
  assert.equal(Boolean(res1.alreadyPaid), false);
  assert.equal(res1.billingCycle, "quarterly");
  assert.ok(res1.periodStart && res1.periodEnd);
  assert.equal(admin.tables.vendors[0].billing_cycle, "quarterly");
  assert.equal(admin.tables.vendors[0].period_start, res1.periodStart);
  assert.equal(admin.tables.vendors[0].period_end, res1.periodEnd);
  assert.equal(admin.tables.vendors[0].subscription_amount_inr, 2240.82);

  // 2. Duplicate callback for same payment must NOT extend expiry or duplicate plan change logs
  const changesBeforeDup = admin.tables.vendor_plan_changes.length;
  const dupRes = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_1",
    razorpayPaymentId: "pay_ok_1",
  });
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.alreadyPaid, true);
  assert.equal(admin.tables.vendors[0].period_end, res1.periodEnd);
  assert.equal(admin.tables.vendor_plan_changes.length, changesBeforeDup);

  // 3. Failed payment cannot extend or activate subscription
  const failRes = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_fail",
    razorpayPaymentId: "pay_bad",
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, "payment_failed");
  assert.equal(admin.tables.vendors[0].period_end, res1.periodEnd);

  // 4. Early renewal (e.g. switching to Yearly while period_end is still in the future)
  const futureEnd = new Date(Date.now() + 2 * 86_400_000).toISOString();
  admin.tables.vendors[0].period_end = futureEnd;
  admin.tables.vendors[0].subscription_expires_at = futureEnd;
  admin.tables.vendor_subscription_payments.push({
    id: "pmt_early_ren",
    vendor_id: "ven_1",
    user_id: "usr_1",
    plan_code: "crave",
    previous_plan_code: "crave",
    billing_cycle: "yearly",
    change_type: "renewal",
    razorpay_order_id: "plink_early_ren",
    payment_link_id: "plink_early_ren",
    payment_reference: "REF-REN-1",
    total_amount_inr: 8022.82,
    status: "pending",
    expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
  });

  const earlyRes = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_early_ren",
    razorpayPaymentId: "pay_ren_1",
  });
  assert.equal(earlyRes.ok, true);
  assert.equal(earlyRes.billingCycle, "yearly");
  assert.equal(
    earlyRes.periodEnd,
    addBillingCycleDuration(futureEnd, "yearly").toISOString(),
  );
  assert.equal(admin.tables.vendors[0].period_start, res1.periodStart);

  // 5. Expired renewal restarts from payment date
  const pastEnd = new Date(Date.now() - 10 * 86_400_000).toISOString();
  admin.tables.vendors[0].period_end = pastEnd;
  admin.tables.vendors[0].subscription_expires_at = pastEnd;
  admin.tables.vendor_subscription_payments.push({
    id: "pmt_exp_ren",
    vendor_id: "ven_1",
    user_id: "usr_1",
    plan_code: "crave",
    previous_plan_code: "crave",
    billing_cycle: "half_yearly",
    change_type: "renewal",
    razorpay_order_id: "plink_exp_ren",
    payment_link_id: "plink_exp_ren",
    payment_reference: "REF-REN-2",
    total_amount_inr: 4246.82,
    status: "pending",
    expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
  });

  const expRes = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_exp_ren",
    razorpayPaymentId: "pay_ren_2",
  });
  assert.equal(expRes.ok, true);
  assert.equal(expRes.billingCycle, "half_yearly");
  assert.notEqual(expRes.periodStart, res1.periodStart);
  assert.equal(
    expRes.periodEnd,
    addBillingCycleDuration(expRes.periodStart, "half_yearly").toISOString(),
  );
});

test("renewal payment link keeps 48-hour validity and expiry reminder triggers 3 days before expiry across non-monthly cycles", async () => {
  assert.equal(PAYMENT_LINK_VALIDITY_HOURS, 48);

  const now = new Date("2026-06-10T06:00:00.000Z");
  const expiresAtIso = new Date("2026-06-13T06:00:00.000Z").toISOString(); // 3 days left
  const admin = createMockAdmin({
    vendors: [
      {
        id: "ven_q",
        owner_id: "usr_q",
        name: "Quarterly Bakery",
        billing_cycle: "quarterly",
        period_start: "2026-03-13T06:00:00.000Z",
        period_end: expiresAtIso,
        subscription_expires_at: expiresAtIso,
      },
    ],
    profiles: [
      { id: "usr_q", email: "baker@sheplates.test", full_name: "Meera", phone: "+919876543210" },
    ],
  });

  // Trigger 3-day expiry notification on quarterly vendor
  const remRes = await maybeSendSubscriptionRenewalReminderForVendor(admin, {
    id: "ven_q",
    owner_id: "usr_q",
    name: "Quarterly Bakery",
    billing_cycle: "quarterly",
    period_end: expiresAtIso,
    subscription_expires_at: expiresAtIso,
    vendor_plans: { code: "thrive", name: "Thrive", monthly_price: 799, quarterly_price: 2199, gst_percent: 18 },
  }, { now });

  assert.equal(remRes.status, "sent");
  assert.equal(admin.tables.notifications.length, 1);
  assert.equal(admin.tables.email_outbox.length, 1);
  assert.equal(admin.tables.vendor_subscription_payments.length, 1);
  const createdLink = admin.tables.vendor_subscription_payments[0];
  assert.equal(createdLink.billing_cycle, "quarterly");
  const validityHours = (Date.parse(createdLink.expires_at) - Date.parse(createdLink.sent_at)) / 3600000;
  assert.equal(Math.round(validityHours), 48);

  // Duplicate reminder run on same expiry window is skipped
  const remDup = await maybeSendSubscriptionRenewalReminderForVendor(admin, {
    id: "ven_q",
    owner_id: "usr_q",
    name: "Quarterly Bakery",
    billing_cycle: "quarterly",
    period_end: expiresAtIso,
    subscription_expires_at: expiresAtIso,
    vendor_plans: { code: "thrive", name: "Thrive", monthly_price: 799, quarterly_price: 2199, gst_percent: 18 },
  }, { now });
  assert.equal(remDup.status, "skipped_already_reminded");

  // Switching billing cycle during renewal generates a cycle-specific payment link (Monthly -> Yearly)
  const yearlySwitch = await ensureVendorRenewalPaymentLink(admin, {
    vendorId: "ven_q",
    ownerId: "usr_q",
    planCode: "thrive",
    billingCycle: "yearly",
    planPrices: admin.tables.vendor_plans,
    expiresAtIso,
    now,
  });
  assert.equal(yearlySwitch.alreadyRenewed, false);
  assert.equal(yearlySwitch.payment?.billing_cycle, "yearly");
  assert.equal(yearlySwitch.payment?.base_amount_inr, 7999);
});

test("derives vendor subscription statuses accurately and preserves agreement + UI hook rules", () => {
  const now = new Date("2026-06-10T06:00:00.000Z");
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "active",
      periodEnd: "2026-06-25T06:00:00.000Z",
      now,
    }),
    "Active",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "active",
      periodEnd: "2026-06-12T06:00:00.000Z",
      now,
    }),
    "Expiring Soon",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "active",
      periodEnd: "2026-06-05T06:00:00.000Z",
      now,
    }),
    "Expired",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      onboardingStatus: "payment_confirmed_awaiting_activation",
      now,
    }),
    "Awaiting Activation",
  );

  // Agreement includes chosen billing cycle & pricing
  const agreement = buildFilledAgreement(
    {
      businessName: "Spice Kitchen",
      category: "Home food",
      ownerName: "Asha",
      phone: "9876543210",
      email: "asha@example.com",
      address: "Chennai",
      fssaiNumber: "12345678901234",
      fssaiExpiry: "2028-01-01",
    },
    "crave",
    {
      billingCycle: "yearly",
      planPrices: [{ code: "crave", monthly_price: 699, yearly_price: 6799, gst_percent: 18 }],
    },
  );
  assert.match(agreement.text, /Yearly/i);
  assert.match(agreement.text, /6799/);

  // UI integration checks (including hook placement before early return in VendorArea)
  const v3 = fs.readFileSync(path.join(ROOT, "components/sheplates-v3.tsx"), "utf8");
  assert.match(v3, /Quarterly Price/);
  assert.match(v3, /Half-Yearly Price/);
  assert.match(v3, /Yearly Price/);
  assert.match(v3, /Filter by billing cycle/);
  assert.match(v3, /Filter by subscription status/);
  assert.match(v3, /Period End \/ Next Renewal:/);
  assert.match(v3, /Total Payable Amount/);

  const flowSrc = fs.readFileSync(path.join(ROOT, "components/vendor-onboarding-flow.tsx"), "utf8");
  assert.match(flowSrc, /BILLING_CYCLES/);
  assert.match(flowSrc, /billingCycle:\s*selectedCycle/);
  assert.match(flowSrc, /Total Payable Amount/);
});

test("H6: subscription payment verification validates amount, INR currency, ownership, signatures, effective date, all 4 cycles, and idempotency", async () => {
  // 1. Checkout & Payment Link HMAC signatures
  const secret = "rzp_test_secret_h6";
  const orderSig = crypto.createHmac("sha256", secret).update("order_h6|pay_h6").digest("hex");
  assert.equal(verifyRazorpayCheckoutSignature("order_h6", "pay_h6", orderSig, secret), true);
  assert.equal(verifyRazorpayCheckoutSignature("order_h6", "pay_h6", "0".repeat(64), secret), false);

  const linkSig = crypto.createHmac("sha256", secret).update("plink_h6|REF-H6|paid|pay_h6").digest("hex");
  assert.equal(verifyRazorpayPaymentLinkSignature("plink_h6", "REF-H6", "paid", "pay_h6", linkSig, secret), true);
  assert.equal(verifyRazorpayPaymentLinkSignature("plink_h6", "REF-H6", "paid", "pay_other", linkSig, secret), false);

  // 2. All 4 billing cycles verified with exact lib/billing.ts totals, keeping store inactive pending Operations activation
  const futureEffectiveDate = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  for (const cycle of ["monthly", "quarterly", "half_yearly", "yearly"]) {
    const pricing = calculateSubscriptionPrice({ planCode: "thrive", billingCycle: cycle });
    const vendorId = `ven_h6_${cycle}`;
    const userId = `usr_h6_${cycle}`;
    const admin = createMockAdmin({
      vendors: [
        {
          id: vendorId,
          owner_id: userId,
          name: `H6 ${cycle} Vendor`,
          verification_status: "verified",
          onboarding_status: "payment_link_sent",
          operational_status: "inactive",
          marketplace_visible: false,
          store_open_today: false,
        },
      ],
      vendor_subscription_payments: [
        {
          id: `pmt_${cycle}`,
          vendor_id: vendorId,
          user_id: userId,
          plan_code: "thrive",
          billing_cycle: cycle,
          change_type: "onboarding",
          razorpay_order_id: `plink_${cycle}`,
          payment_link_id: `plink_${cycle}`,
          payment_reference: `REF-${cycle}`,
          amount_paise: pricing.totalPayablePaise,
          base_amount_inr: pricing.baseAmountInr,
          gst_percent: pricing.gstRatePercent,
          gst_amount_inr: pricing.gstAmountInr,
          total_amount_inr: pricing.totalPayableInr,
          effective_from: cycle === "yearly" ? futureEffectiveDate : new Date().toISOString().slice(0, 10),
          status: "pending",
          expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
        },
      ],
    });

    // Reject wrong currency
    const badCurrency = await confirmVendorSubscriptionPayment(admin, {
      paymentLinkId: `plink_${cycle}`,
      razorpayPaymentId: `pay_${cycle}`,
      amountPaise: pricing.totalPayablePaise,
      currency: "USD",
    });
    assert.equal(badCurrency.ok, false);
    assert.equal(badCurrency.reason, "currency_mismatch");

    // Reject wrong owner
    const badOwner = await confirmVendorSubscriptionPayment(admin, {
      paymentLinkId: `plink_${cycle}`,
      razorpayPaymentId: `pay_${cycle}`,
      amountPaise: pricing.totalPayablePaise,
      currency: "INR",
      expectedUserId: "other_user",
    });
    assert.equal(badOwner.ok, false);
    assert.equal(badOwner.reason, "ownership_mismatch");

    // Reject mismatched or zero amount
    const badAmount = await confirmVendorSubscriptionPayment(admin, {
      paymentLinkId: `plink_${cycle}`,
      razorpayPaymentId: `pay_${cycle}`,
      amountPaise: 0,
      currency: "INR",
    });
    assert.equal(badAmount.ok, false);
    assert.equal(badAmount.reason, "amount_mismatch");

    // Vendor state must still be unactivated after rejected checks
    assert.equal(admin.tables.vendors[0].onboarding_status, "payment_link_sent");
    assert.equal(admin.tables.vendors[0].period_end ?? null, null);

    // Valid payment confirmation succeeds and calculates correct calendar-month period_start & period_end
    const okRes = await confirmVendorSubscriptionPayment(admin, {
      paymentLinkId: `plink_${cycle}`,
      razorpayPaymentId: `pay_${cycle}`,
      amountPaise: pricing.totalPayablePaise,
      currency: "INR",
      expectedUserId: userId,
      expectedVendorId: vendorId,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.alreadyPaid, false);
    assert.equal(okRes.billingCycle, cycle);
    if (cycle === "yearly") {
      assert.equal(okRes.periodStart, `${futureEffectiveDate}T00:00:00.000Z`);
    }
    assert.equal(
      okRes.periodEnd,
      cycle === "monthly" ? new Date(Date.parse(okRes.periodStart) + 35 * 86400000).toISOString() : addBillingCycleDuration(okRes.periodStart, cycle).toISOString(),
    );

    // Preserves Operations activation gate (does not auto-activate or open shop)
    assert.equal(admin.tables.vendors[0].onboarding_status, "payment_confirmed_awaiting_activation");
    assert.equal(admin.tables.vendors[0].operational_status, "inactive");
    assert.equal(admin.tables.vendors[0].marketplace_visible, false);
    assert.equal(admin.tables.vendors[0].billing_status, "paid");

    // Duplicate webhook event returns alreadyPaid=true and leaves period_end untouched
    const dupRes = await confirmVendorSubscriptionPayment(admin, {
      paymentLinkId: `plink_${cycle}`,
      razorpayPaymentId: `pay_${cycle}`,
      amountPaise: pricing.totalPayablePaise,
      currency: "INR",
    });
    assert.equal(dupRes.ok, true);
    assert.equal(dupRes.alreadyPaid, true);
    assert.equal(admin.tables.vendors[0].period_end, okRes.periodEnd);
  }

  // 3. Backend payment routes explicitly use lib/billing.ts & webhook checks currency/amount mismatches
  const onboardingRoute = fs.readFileSync(path.join(ROOT, "app/api/vendor/onboarding-flow/route.ts"), "utf8");
  assert.match(onboardingRoute, /from "@\/lib\/billing"/);
  assert.match(onboardingRoute, /calculateSubscriptionPrice/);
  assert.match(onboardingRoute, /ownership_mismatch/);

  const webhookRoute = fs.readFileSync(path.join(ROOT, "app/api/payments/razorpay/webhook/route.ts"), "utf8");
  assert.match(webhookRoute, /currency_mismatch/);
  assert.match(webhookRoute, /amount_mismatch/);
});

test("H7: plan upgrades, downgrades, and billing-cycle changes calculate full upfront totals with zero proration, stay Scheduled until current period end, and auto-activate when due", async () => {
  const now = new Date("2026-06-10T06:00:00.000Z");
  const currentPeriodEnd = "2026-06-25T06:00:00.000Z";

  // 1. Mid-term upgrade preview (Crave Monthly -> Crown Yearly)
  const upgPreview = calculateSubscriptionChangePreview({
    currentPlanCode: "crave",
    currentBillingCycle: "monthly",
    currentPeriodEnd,
    newPlanCode: "crown",
    newBillingCycle: "yearly",
    now,
  });
  assert.equal(upgPreview.changeType, "upgrade");
  assert.equal(upgPreview.isImmediate, false);
  assert.equal(upgPreview.adjustmentAmountInr, 0);
  assert.equal(upgPreview.baseAmountInr, 999 * 12);
  assert.equal(upgPreview.gstAmountInr, roundCurrency(999 * 12 * 0.18));
  assert.equal(upgPreview.additionalPayableInr, roundCurrency(999 * 12 * 1.18));
  assert.equal(upgPreview.effectiveDate, currentPeriodEnd);
  assert.equal(upgPreview.revisedPeriodEnd, "2027-06-25T06:00:00.000Z");
  assert.equal(upgPreview.remainingPeriodLabel, "15 days remaining");

  // 2. Mid-term billing cycle change on same plan (Thrive Monthly -> Thrive Quarterly)
  const cyclePreview = calculateSubscriptionChangePreview({
    currentPlanCode: "thrive",
    currentBillingCycle: "monthly",
    currentPeriodEnd,
    newPlanCode: "thrive",
    newBillingCycle: "quarterly",
    now,
  });
  assert.equal(cyclePreview.changeType, "cycle_change");
  assert.equal(cyclePreview.isImmediate, false);
  assert.equal(cyclePreview.adjustmentAmountInr, 0);
  assert.equal(cyclePreview.additionalPayableInr, roundCurrency(799 * 3 * 1.18));
  assert.equal(cyclePreview.effectiveDate, currentPeriodEnd);
  assert.equal(cyclePreview.revisedPeriodEnd, "2026-09-25T06:00:00.000Z");

  // 3. Mid-term downgrade preview (Crown Yearly -> Crave Monthly)
  const downPreview = calculateSubscriptionChangePreview({
    currentPlanCode: "crown",
    currentBillingCycle: "yearly",
    currentPeriodEnd,
    newPlanCode: "crave",
    newBillingCycle: "monthly",
    now,
  });
  assert.equal(downPreview.changeType, "downgrade");
  assert.equal(downPreview.isImmediate, false);
  assert.equal(downPreview.adjustmentAmountInr, 0);
  assert.equal(downPreview.additionalPayableInr, roundCurrency(699 * 1.18));
  assert.equal(downPreview.effectiveDate, currentPeriodEnd);
  assert.equal(downPreview.revisedPeriodEnd, "2026-07-25T06:00:00.000Z");

  // 4. Backend payment verification for a mid-term downgrade schedules it WITHOUT overwriting current Crown plan until expiry
  const activeFutureEnd = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const craving = calculateSubscriptionPrice({ planCode: "crave", billingCycle: "monthly" });
  const admin = createMockAdmin({
    vendors: [
      {
        id: "ven_h7",
        owner_id: "usr_h7",
        name: "H7 Kitchen",
        plan_id: "p4", // Crown currently active
        billing_cycle: "yearly",
        period_start: "2025-12-28T06:00:00.000Z",
        period_end: activeFutureEnd,
        subscription_expires_at: activeFutureEnd,
        operational_status: "active",
      },
    ],
    vendor_menu_items: Array.from({ length: 105 }, (_, i) => ({
      id: `item_${i + 1}`,
      vendor_id: "ven_h7",
      active: true,
      created_at: new Date(Date.now() + i * 1000).toISOString(),
    })),
    vendor_subscription_payments: [
      {
        id: "pmt_h7_fail",
        vendor_id: "ven_h7",
        user_id: "usr_h7",
        plan_code: "crave",
        previous_plan_code: "crown",
        billing_cycle: "monthly",
        previous_billing_cycle: "yearly",
        adjustment_amount: 0,
        payment_reference: "SHP-CHG-FAIL",
        change_type: "downgrade",
        razorpay_order_id: "order_h7_fail",
        amount_paise: craving.totalPayablePaise,
        status: "failed",
      },
      {
        id: "pmt_h7_sched",
        vendor_id: "ven_h7",
        user_id: "usr_h7",
        plan_code: "crave",
        previous_plan_code: "crown",
        billing_cycle: "monthly",
        previous_billing_cycle: "yearly",
        adjustment_amount: 0,
        payment_reference: "SHP-CHG-1",
        change_type: "downgrade",
        razorpay_order_id: "order_h7_sched",
        amount_paise: craving.totalPayablePaise,
        base_amount_inr: craving.baseAmountInr,
        gst_percent: craving.gstRatePercent,
        gst_amount_inr: craving.gstAmountInr,
        total_amount_inr: craving.totalPayableInr,
        status: "created",
      },
    ],
  });

  // Failed payment must NOT schedule or change plan
  const failRes = await confirmVendorSubscriptionPayment(admin, {
    razorpayOrderId: "order_h7_fail",
    razorpayPaymentId: "pay_bad",
    currency: "INR",
  });
  assert.equal(failRes.ok, false);
  assert.equal(admin.tables.vendor_plan_changes.length, 0);
  assert.equal(admin.tables.vendors[0].plan_id, "p4");

  // Successful advance payment marks change as Scheduled and preserves current Crown plan until activeFutureEnd
  const okRes = await confirmVendorSubscriptionPayment(admin, {
    razorpayOrderId: "order_h7_sched",
    razorpayPaymentId: "pay_h7_1",
    amountPaise: craving.totalPayablePaise,
    currency: "INR",
    expectedUserId: "usr_h7",
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.periodStart, activeFutureEnd);
  assert.equal(okRes.periodEnd, addBillingCycleDuration(activeFutureEnd, "monthly").toISOString());
  assert.equal(admin.tables.vendors[0].plan_id, "p4"); // Still Crown!
  assert.equal(admin.tables.vendors[0].billing_cycle, "yearly"); // Still Yearly!
  assert.equal(admin.tables.vendors[0].scheduled_plan_code, "crave");
  assert.equal(admin.tables.vendors[0].scheduled_billing_cycle, "monthly");
  assert.equal(admin.tables.vendor_plan_changes.length, 1);
  assert.equal(admin.tables.vendor_plan_changes[0].status, "scheduled");
  assert.equal(admin.tables.vendor_plan_changes[0].previous_billing_cycle, "yearly");
  assert.equal(admin.tables.vendor_plan_changes[0].new_billing_cycle, "monthly");
  assert.equal(admin.tables.vendor_plan_changes[0].adjustment_amount, 0);
  assert.equal(admin.tables.vendor_plan_changes[0].payment_reference, "SHP-CHG-1");

  // Calling applyDueScheduledPlanChanges BEFORE activeFutureEnd does nothing
  const earlyApply = await applyDueScheduledPlanChanges(admin, {
    vendorId: "ven_h7",
    now: new Date(Date.now() + 1000),
  });
  assert.equal(earlyApply.appliedCount, 0);
  assert.equal(admin.tables.vendors[0].plan_id, "p4");

  // Calling applyDueScheduledPlanChanges AFTER activeFutureEnd activates Crave Monthly and enforces plan limit (100 max products on Crave)
  const dueApply = await applyDueScheduledPlanChanges(admin, {
    vendorId: "ven_h7",
    now: new Date(new Date(activeFutureEnd).getTime() + 60_000),
  });
  assert.equal(dueApply.appliedCount, 1);
  assert.equal(admin.tables.vendors[0].plan_id, "p2"); // Now Crave!
  assert.equal(admin.tables.vendors[0].billing_cycle, "monthly");
  assert.equal(admin.tables.vendors[0].period_start, activeFutureEnd);
  assert.equal(admin.tables.vendors[0].period_end, okRes.periodEnd);
  assert.equal(admin.tables.vendors[0].scheduled_plan_code, null);
  assert.equal(admin.tables.vendor_plan_changes[0].status, "applied");
  const activeItemsLeft = admin.tables.vendor_menu_items.filter((i) => i.active).length;
  assert.equal(activeItemsLeft, 100);

  // Re-running auto-activation is idempotent
  const repeatApply = await applyDueScheduledPlanChanges(admin, {
    vendorId: "ven_h7",
    now: new Date(new Date(activeFutureEnd).getTime() + 120_000),
  });
  assert.equal(repeatApply.appliedCount, 0);

  // 5. Confirmation UI displays all 11 H7 fields & history + Operations/Admin visibility
  const v3 = fs.readFileSync(path.join(ROOT, "components/sheplates-v3.tsx"), "utf8");
  for (const label of [
    "Current Plan:",
    "New Plan:",
    "Current Billing Cycle:",
    "New Billing Cycle:",
    "Remaining Subscription Period:",
    "Current Subscription End Date:",
    "Applicable Credit or Adjustment:",
    "Additional Payable Amount:",
    "Effective Date:",
    "Revised Subscription End Date:",
    "Subscription Change History",
    "Scheduled Change Active",
  ]) {
    assert.ok(v3.includes(label), `Expected H7 UI label: ${label}`);
  }
});

test("Task H8: monthly vendor migration dry-run report, incomplete-record flagging, Operations confirmation & non-expiry guard", async () => {
  const janStart = "2026-01-31T10:00:00.000Z";
  const febEnd = "2026-02-28T10:00:00.000Z";
  const marPaid = "2026-03-10T08:30:00.000Z";

  const report = buildMonthlyMigrationReport({
    vendors: [
      {
        id: "v_verified",
        owner_id: "u1",
        name: "Spice Kitchen",
        vendor_kind: "subscription",
        billing_cycle: "monthly",
        billing_status: "paid",
        operational_status: "active",
        period_start: janStart,
        period_end: febEnd,
        vendor_plans: { code: "crave", name: "Crave" },
      },
      {
        id: "v_pending",
        owner_id: "u2",
        name: "Green Bowl",
        vendor_kind: "subscription",
        billing_cycle: "monthly",
        billing_status: "paid",
        operational_status: "active",
        period_start: null,
        period_end: null,
        subscription_date_verification_status: "pending_review",
        vendor_plans: { code: "thrive", name: "Thrive" },
      },
      {
        id: "v_incomplete",
        owner_id: "u3",
        name: "Legacy Tiffin",
        vendor_kind: "subscription",
        billing_cycle: "monthly",
        billing_status: "paid",
        operational_status: "active",
        period_start: null,
        period_end: null,
        vendor_plans: { code: "crown", name: "Crown" },
      },
      {
        id: "v_quarterly",
        owner_id: "u4",
        name: "Quarterly Baker",
        vendor_kind: "subscription",
        billing_cycle: "quarterly",
        billing_status: "paid",
        operational_status: "active",
        vendor_plans: { code: "crave", name: "Crave" },
      },
      {
        id: "v_unpaid",
        owner_id: "u5",
        name: "Draft Kitchen",
        vendor_kind: "subscription",
        billing_cycle: "monthly",
        billing_status: "pending",
        operational_status: "inactive",
        vendor_plans: { code: "taster", name: "Taster" },
      },
    ],
    payments: [
      { id: "pay_1", vendor_id: "v_verified", plan_code: "crave", billing_cycle: "monthly", status: "paid", paid_at: janStart },
      { id: "pay_2", vendor_id: "v_pending", plan_code: "thrive", billing_cycle: "monthly", status: "paid", paid_at: marPaid },
    ],
    profiles: [
      { id: "u1", full_name: "Anitha" },
      { id: "u2", full_name: "Karthik" },
      { id: "u3", full_name: "Meena" },
    ],
  });

  // Only monthly paying vendors appear in report
  assert.equal(report.summary.dryRunOnly, true);
  assert.equal(report.summary.totalMonthlyPayingVendors, 3);
  assert.equal(report.summary.alreadyVerifiedCount, 1);
  assert.equal(report.summary.pendingReviewCount, 1);
  assert.equal(report.summary.incompleteRecordCount, 1);

  const byId = new Map(report.rows.map((r) => [r.vendorId, r]));
  // Incomplete payment record gets NO arbitrary dates
  const incRow = byId.get("v_incomplete");
  assert.ok(incRow);
  assert.equal(incRow.operationsVerificationStatus, "incomplete_payment_record");
  assert.equal(incRow.proposedPeriodStart, null);
  assert.equal(incRow.proposedPeriodEnd, null);
  assert.equal(incRow.awaitingDateVerification, true);
  assert.ok(incRow.incompleteReason);

  // Pending review vendor gets paid_at + 1 calendar month proposal
  const pendRow = byId.get("v_pending");
  assert.ok(pendRow);
  assert.equal(pendRow.operationsVerificationStatus, "pending_review");
  assert.equal(pendRow.lastSuccessfulPaymentAt, marPaid);
  assert.equal(pendRow.proposedPeriodStart, marPaid);
  assert.equal(pendRow.proposedPeriodEnd, addBillingCycleDuration(marPaid, "monthly").toISOString());
  assert.equal(pendRow.existingPeriodStart, null);
  assert.equal(pendRow.existingPeriodEnd, null);

  // Existing valid dates remain verified and untouched
  const verRow = byId.get("v_verified");
  assert.ok(verRow);
  assert.equal(verRow.operationsVerificationStatus, "verified");
  assert.equal(verRow.existingPeriodStart, janStart);
  assert.equal(verRow.existingPeriodEnd, febEnd);
  assert.equal(verRow.awaitingDateVerification, false);

  // Vendors awaiting date verification are NEVER marked Expired
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: "2020-01-01T00:00:00.000Z",
      subscriptionDateVerificationStatus: "pending_review",
    }),
    "Active",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: null,
      subscriptionDateVerificationStatus: "incomplete_payment_record",
    }),
    "Active",
  );

  // Operations confirms dates -> updates vendor, preserves payment history, writes review + audit + notification + email
  const originalPaymentSnapshot = {
    id: "pay_2",
    vendor_id: "v_pending",
    plan_code: "thrive",
    billing_cycle: "monthly",
    status: "paid",
    paid_at: marPaid,
    total_amount_inr: 942.82,
  };
  const admin = createMockAdmin({
    vendors: [
      {
        id: "v_pending",
        owner_id: "u2",
        name: "Green Bowl",
        vendor_kind: "subscription",
        billing_cycle: "monthly",
        billing_status: "paid",
        operational_status: "active",
        plan_id: "p3",
        period_start: null,
        period_end: null,
        subscription_date_verification_status: "pending_review",
        vendor_plans: { code: "thrive", name: "Thrive" },
      },
    ],
    vendor_subscription_payments: [{ ...originalPaymentSnapshot }],
    vendor_compliance_profiles: [{ vendor_id: "v_pending", business_email: "greenbowl@test.com", authorised_rep_name: "Karthik" }],
  });

  await assert.rejects(
    confirmVendorSubscriptionMigrationDates(admin, {
      vendorId: "v_pending",
      periodStart: marPaid,
      periodEnd: marPaid,
      actorId: "ops_1",
      actorRole: "operations",
    }),
    /Period End must be after Period Start/,
  );

  const confirmedEnd = addBillingCycleDuration(marPaid, "monthly").toISOString();
  const res = await confirmVendorSubscriptionMigrationDates(admin, {
    vendorId: "v_pending",
    periodStart: marPaid,
    periodEnd: confirmedEnd,
    actorId: "ops_1",
    actorRole: "operations",
    note: "Verified Razorpay ledger settlement.",
  });

  assert.equal(res.ok, true);
  assert.equal(res.periodStart, marPaid);
  assert.equal(res.periodEnd, confirmedEnd);
  assert.equal(res.vendorNotified, true);
  assert.equal(admin.tables.vendors[0].period_start, marPaid);
  assert.equal(admin.tables.vendors[0].period_end, confirmedEnd);
  assert.equal(admin.tables.vendors[0].subscription_date_verification_status, "verified");
  assert.deepEqual(admin.tables.vendor_subscription_payments[0], originalPaymentSnapshot);
  assert.equal(admin.tables.vendor_subscription_migration_reviews.length, 1);
  assert.equal(admin.tables.vendor_subscription_migration_reviews[0].operations_status, "confirmed");
  assert.equal(admin.tables.audit_logs[0].action, "vendor_subscription_migration_dates_confirmed");
  assert.equal(admin.tables.notifications[0].kind, "vendor_subscription_dates_confirmed");
  assert.equal(admin.tables.email_outbox[0].template, "vendor_subscription_dates_confirmed");

  // SQL migration, API endpoint, and Operations UI strings exist
  const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261223000200_vendor_subscription_migration_h8.sql"), "utf8");
  assert.match(sql, /vendor_subscription_migration_reviews/);
  assert.match(sql, /subscription_date_verification_status/);
  assert.match(sql, /enforce_vendor_activation_gate/);
  assert.match(sql, /NEW\.operational_status IS DISTINCT FROM OLD\.operational_status/);
  const routeSrc = fs.readFileSync(path.join(ROOT, "app/api/operations/subscription-migration/route.ts"), "utf8");
  assert.match(routeSrc, /confirm_dates/);
  assert.match(routeSrc, /flag_manual_review/);
  const v3 = fs.readFileSync(path.join(ROOT, "components/sheplates-v3.tsx"), "utf8");
  assert.ok(v3.includes("Subscription Date Migration (Dry-Run &amp; Verify)"));
  assert.ok(v3.includes("Download Dry-Run CSV"));
});

test("Task H9: 7/3/1-day reminders, 3-day grace period, shop hiding/order blocking, restoration on renewal & admin-suspension safety", async () => {
  assert.deepEqual([...SUBSCRIPTION_REMINDER_INTERVALS], [7, 3, 1]);
  assert.equal(SUBSCRIPTION_GRACE_PERIOD_DAYS, 3);

  const expiryIso = "2026-12-20T06:00:00.000Z"; // IST 2026-12-20
  const expectedGraceEnd = computeGracePeriodEndIso(expiryIso, 3);
  assert.equal(expectedGraceEnd?.slice(0, 10), "2026-12-23");

  // Status derivation across lifecycle in IST
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: expiryIso,
      now: new Date("2026-12-13T06:00:00.000Z"), // 7 days left
    }),
    "Active",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: expiryIso,
      now: new Date("2026-12-17T06:00:00.000Z"), // 3 days left
    }),
    "Expiring Soon",
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: expiryIso,
      gracePeriodEnd: expectedGraceEnd,
      now: new Date("2026-12-21T06:00:00.000Z"), // 1 day past expiry -> Grace Period
    }),
    "Grace Period",
  );
  assert.equal(
    computeRemainingGraceDays({
      periodEnd: expiryIso,
      gracePeriodEnd: expectedGraceEnd,
      now: new Date("2026-12-21T06:00:00.000Z"),
    }),
    2,
  );
  assert.equal(
    deriveVendorSubscriptionStatus({
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: expiryIso,
      gracePeriodEnd: expectedGraceEnd,
      now: new Date("2026-12-24T06:00:00.000Z"), // 4 days past expiry -> Expired
    }),
    "Expired",
  );
  assert.equal(
    isVendorSubscriptionCustomerBlocked({
      vendorKind: "subscription",
      operationalStatus: "Active",
      onboardingStatus: "active",
      periodEnd: expiryIso,
      gracePeriodEnd: expectedGraceEnd,
      now: new Date("2026-12-21T06:00:00.000Z"),
    }).reason,
    "grace_period",
  );

  // Full lifecycle simulation with mock DB
  const unpublishedProduct = { id: "prod_unpub", vendor_id: "ven_h9_active", active: false, name: "Draft Spice" };
  const publishedProduct = { id: "prod_pub", vendor_id: "ven_h9_active", active: true, name: "Idli Batter" };
  const admin = createMockAdmin({
    platform_settings: [
      {
        id: "ps_sub",
        setting_key: "subscription_lifecycle",
        config: {
          grace_period_days: 3,
          grace_period_shop_visible: false,
          grace_period_ordering_enabled: false,
          reminder_intervals_days: [7, 3, 1],
        },
      },
    ],
    vendors: [
      {
        id: "ven_h9_active",
        owner_id: "usr_h9_1",
        name: "Madurai Kitchen",
        vendor_kind: "subscription",
        verification_status: "verified",
        operational_status: "active",
        onboarding_status: "active",
        marketplace_visible: true,
        admin_suspended: false,
        plan_id: "p2",
        billing_cycle: "monthly",
        billing_status: "paid",
        subscription_status: "active",
        period_start: "2026-11-20T06:00:00.000Z",
        period_end: expiryIso,
        subscription_started_at: "2026-11-20T06:00:00.000Z",
        subscription_expires_at: expiryIso,
        vendor_plans: { code: "crave", name: "Crave", monthly_price: 699, quarterly_price: 1899, half_yearly_price: 3599, yearly_price: 6799, gst_percent: 18 },
      },
      {
        id: "ven_h9_admin_susp",
        owner_id: "usr_h9_2",
        name: "Suspended Bakery",
        vendor_kind: "subscription",
        verification_status: "verified",
        operational_status: "inactive",
        onboarding_status: "active",
        marketplace_visible: false,
        admin_suspended: true,
        plan_id: "p3",
        billing_cycle: "monthly",
        billing_status: "paid",
        subscription_status: "expired",
        subscription_hidden_at: "2026-12-10T00:00:00.000Z",
        period_start: "2026-11-01T06:00:00.000Z",
        period_end: "2026-12-01T06:00:00.000Z",
        subscription_started_at: "2026-11-01T06:00:00.000Z",
        subscription_expires_at: "2026-12-01T06:00:00.000Z",
        vendor_plans: { code: "thrive", name: "Thrive", monthly_price: 799, quarterly_price: 2199, half_yearly_price: 4199, yearly_price: 7999, gst_percent: 18 },
      },
    ],
    vendor_menu_items: [publishedProduct, unpublishedProduct],
    profiles: [
      { id: "usr_h9_1", full_name: "Priya", phone: "9876543210" },
      { id: "usr_h9_2", full_name: "Ravi", phone: "9876543211" },
    ],
    vendor_compliance_profiles: [
      { vendor_id: "ven_h9_active", business_email: "madurai@sheplates.test", contact_phone: "9876543210", authorised_rep_name: "Priya" },
    ],
  });

  // 1) 7-day reminder
  const r7 = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-13T06:00:00.000Z") });
  assert.equal(r7.remindedByInterval.days7, 1);
  assert.match(admin.tables.notifications[0].body, /due to expire in 7 days, on 20 Dec 2026/);

  // Re-run on same 7-day mark -> idempotent (no duplicate)
  const r7Dup = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-13T10:00:00.000Z") });
  assert.equal(r7Dup.reminded, 0);
  assert.equal(r7Dup.skippedAlreadyReminded, 1);

  // 2) 3-day reminder
  const r3 = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-17T06:00:00.000Z") });
  assert.equal(r3.remindedByInterval.days3, 1);
  assert.match(admin.tables.notifications[admin.tables.notifications.length - 1].body, /will expire in 3 days, on 20 Dec 2026/);

  // 3) 1-day reminder
  const r1 = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-19T06:00:00.000Z") });
  assert.equal(r1.remindedByInterval.days1, 1);
  assert.match(admin.tables.notifications[admin.tables.notifications.length - 1].body, /expires tomorrow\./);

  // Customer ordering STILL allowed on Dec 19 before expiry
  const preExpOrder = await assertVendorSubscriptionAllowsCustomerOrders(admin, "ven_h9_active", new Date("2026-12-19T10:00:00.000Z"));
  assert.equal(preExpOrder.allowed, true);

  // 4) Enter 3-day Grace Period on Dec 21 -> shop hidden immediately & orders blocked
  const rGrace = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-21T06:00:00.000Z") });
  assert.equal(rGrace.movedToGracePeriod, 1);
  assert.equal(rGrace.shopsHidden, 1);
  assert.equal(admin.tables.vendors[0].subscription_status, "grace_period");
  assert.equal(admin.tables.vendors[0].marketplace_visible, false);
  assert.ok(admin.tables.vendors[0].subscription_hidden_at);
  const graceOrderGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, "ven_h9_active", new Date("2026-12-21T10:00:00.000Z"));
  assert.equal(graceOrderGuard.allowed, false);
  assert.equal(graceOrderGuard.reason, "grace_period");

  // 5) Move to Expired after grace period ends on Dec 24 -> stays hidden, orders blocked, existing products untouched
  const rExp = await runVendorSubscriptionLifecycle(admin, { now: new Date("2026-12-24T06:00:00.000Z") });
  assert.equal(rExp.movedToExpired, 1);
  assert.equal(admin.tables.vendors[0].subscription_status, "expired");
  assert.equal(admin.tables.vendors[0].marketplace_visible, false);
  assert.equal(admin.tables.vendor_menu_items[0].active, true);
  assert.equal(admin.tables.vendor_menu_items[1].active, false);
  const expMsg = admin.tables.notifications.find((n) => n.kind === "vendor_subscription_expired");
  assert.ok(expMsg);
  assert.match(expMsg.body, /Your subscription has expired, and your shop is temporarily unavailable to customers\. Kindly renew your subscription to restore your shop visibility\./);
  const expOrderGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, "ven_h9_active", new Date("2026-12-24T10:00:00.000Z"));
  assert.equal(expOrderGuard.allowed, false);

  // 6) Renewal payment restores shop visibility automatically (without auto-publishing unpublished products)
  const renewPrice = calculateSubscriptionPrice({ planCode: "crave", billingCycle: "monthly", gstRatePercent: 18 });
  admin.tables.vendor_subscription_payments.push({
    id: "pmt_h9_restore",
    vendor_id: "ven_h9_active",
    user_id: "usr_h9_1",
    plan_code: "crave",
    previous_plan_code: "crave",
    billing_cycle: "monthly",
    change_type: "renewal",
    razorpay_order_id: "order_h9_restore",
    payment_link_id: "plink_h9_restore",
    amount_paise: renewPrice.totalPayablePaise,
    base_amount_inr: renewPrice.baseAmountInr,
    gst_percent: renewPrice.gstRatePercent,
    gst_amount_inr: renewPrice.gstAmountInr,
    total_amount_inr: renewPrice.totalPayableInr,
    status: "pending",
  });
  const restoreRes = await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_h9_restore",
    razorpayOrderId: "order_h9_restore",
    razorpayPaymentId: "pay_h9_restore",
    amountPaise: renewPrice.totalPayablePaise,
    currency: "INR",
    expectedUserId: "usr_h9_1",
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(admin.tables.vendors[0].subscription_status, "active");
  assert.equal(admin.tables.vendors[0].grace_period_end, null);
  assert.equal(admin.tables.vendors[0].subscription_hidden_at, null);
  assert.equal(admin.tables.vendors[0].marketplace_visible, true);
  // Unpublished products remain unpublished!
  assert.equal(admin.tables.vendor_menu_items[0].active, true);
  assert.equal(admin.tables.vendor_menu_items[1].active, false);
  const restoredNotice = admin.tables.notifications.find(
    (n) => n.recipient_id === "usr_h9_1" && n.kind === "vendor_subscription_renewed",
  );
  assert.ok(restoredNotice);
  assert.equal(
    restoredNotice.body,
    "Your subscription has been successfully renewed. Your eligible shop visibility and subscription benefits have been restored. Thank you for continuing your journey with Sheplates.",
  );

  // 7) Administratively suspended vendor MUST NOT be reopened after renewal payment!
  const suspPrice = calculateSubscriptionPrice({ planCode: "thrive", billingCycle: "monthly", gstRatePercent: 18 });
  admin.tables.vendor_subscription_payments.push({
    id: "pmt_h9_susp",
    vendor_id: "ven_h9_admin_susp",
    user_id: "usr_h9_2",
    plan_code: "thrive",
    previous_plan_code: "thrive",
    billing_cycle: "monthly",
    change_type: "renewal",
    razorpay_order_id: "order_h9_susp",
    payment_link_id: "plink_h9_susp",
    amount_paise: suspPrice.totalPayablePaise,
    base_amount_inr: suspPrice.baseAmountInr,
    gst_percent: suspPrice.gstRatePercent,
    gst_amount_inr: suspPrice.gstAmountInr,
    total_amount_inr: suspPrice.totalPayableInr,
    status: "pending",
  });
  await confirmVendorSubscriptionPayment(admin, {
    paymentLinkId: "plink_h9_susp",
    razorpayOrderId: "order_h9_susp",
    razorpayPaymentId: "pay_h9_susp",
    amountPaise: suspPrice.totalPayablePaise,
    currency: "INR",
    expectedUserId: "usr_h9_2",
  });
  assert.equal(admin.tables.vendors[1].operational_status, "inactive");
  assert.equal(admin.tables.vendors[1].marketplace_visible, false);

  // 8) Verify H9 SQL migration, UI labels, and Admin/Operations dashboard filters
  const h9Sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261223000300_vendor_subscription_lifecycle_h9.sql"), "utf8");
  for (const needle of ["subscription_lifecycle", "grace_period_end", "subscription_hidden_at", "vendor_subscription_lifecycle_logs", "uq_vendor_sub_reminder_cycle_interval"]) {
    assert.ok(h9Sql.includes(needle), `Expected H9 SQL identifier: ${needle}`);
  }
  const v3Src = fs.readFileSync(path.join(ROOT, "components/sheplates-v3.tsx"), "utf8");
  for (const label of [
    "Subscription in Grace Period",
    "Grace Period End Date",
    "Remaining Grace Period",
    "Your subscription has expired, and your shop is temporarily unavailable to customers. Kindly renew your subscription to restore your shop visibility.",
    "Shop Visibility:",
    "Last Reminder Sent:",
    "Grace Period End Date:",
    "Remaining Days:",
    "Active Subscriptions",
    "Expiring Subscriptions",
    "Expired Subscriptions",
  ]) {
    assert.ok(v3Src.includes(label), `Expected H9 UI text: ${label}`);
  }
});

test("Welcome uses inclusive India dates and the same fixed March expiry", () => {
  const welcome = { code: "WELCOME2027", active: true, starts_on: "2026-12-24", ends_on: "2027-01-15" };
  const eligible = time => offerError(welcome, "monthly", true, new Date(time));
  assert.ok(eligible("2026-12-23T18:29:59Z"));
  assert.ok(eligible("2027-01-15T18:30:00Z"));
  for (const time of ["2026-12-23T18:30:00Z", "2027-01-15T18:29:59Z"]) {
    assert.equal(eligible(time), "");
    assert.equal(offerEnd(welcome.code, time), "2027-03-14T23:59:59.999+05:30");
    assert.ok(offerError(welcome, "monthly", false, new Date(time)));
    assert.ok(offerError(welcome, "yearly", true, new Date(time)));
  }
});

test("Offers preserve price, extend once from active expiry, and require payment", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T04:00:00Z") });
  for (const [code, cycle, expected] of [
    ["QUARTERPLUS1", "quarterly", "2030-05-31"],
    ["HALFYEARPLUS2", "half_yearly", "2030-09-30"],
    ["ANNUALPLUS3", "yearly", "2031-04-30"],
  ]) {
    const start = "2030-01-31T00:00:00.000Z";
    const admin = createMockAdmin({
      vendor_subscription_offers: [{ code, active: true }],
      vendors: [{ id: "v", owner_id: "u", period_end: start }],
      vendor_subscription_payments: [{ id: "p", user_id: "u", vendor_id: "v", payment_reference: "ref",
        change_type: "renewal", billing_cycle: cycle, payment_link_id: "link", status: "pending",
        amount_paise: 50000, plan_code: "crave" }],
    });
    const request = { action: "bind_offer", code, reference: "ref" };
    assert.ok((await offerAction(admin, "other", "vendor", request)).error);
    assert.ok((await offerAction(admin, "u", "vendor", { action: "manage_offers" })).error);
    const applied = await offerAction(admin, "u", "vendor", request);
    assert.equal(applied.end.slice(0,10), expected);
    const confirmation = { paymentLinkId: "link", razorpayPaymentId: "pay", amountPaise: 50000 };
    assert.equal((await confirmVendorSubscriptionPayment(admin, { ...confirmation, amountPaise: 50 })).ok, false);
    assert.equal(admin.tables.vendors[0].period_end, start);
    const result = await confirmVendorSubscriptionPayment(admin, confirmation);
    assert.equal(result.periodEnd, applied.end);
    assert.equal((await confirmVendorSubscriptionPayment(admin, confirmation)).alreadyPaid, true);
    assert.equal(admin.tables.vendors[0].subscription_expires_at, applied.end);
    assert.equal(admin.tables.vendor_subscription_payments[0].amount_paise, 50000);
  }
});

test("Welcome checks vendor history, permissions and withdrawal before settlement", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T04:00:00Z") });
  const code = "WELCOME2027";
  const admin = createMockAdmin({
    vendor_subscription_offers: [{ code, active: true }],
    vendors: [{ id: "v", owner_id: "u" }],
    vendor_subscription_payments: [{ id: "p", user_id: "u", vendor_id: "v", payment_reference: "ref",
      change_type: "onboarding", billing_cycle: "monthly", payment_link_id: "link", status: "pending",
      amount_paise: 50000, plan_code: "crave" }],
  });
  const request = { action: "bind_offer", reference: "ref", code };
  admin.tables.vendor_subscription_payments.push({ id: "old", vendor_id: "v", status: "paid" });
  assert.match((await offerAction(admin, "u", "vendor", request)).error, /new vendors/);
  admin.tables.vendor_subscription_payments.pop();
  const result = await offerAction(admin, "u", "vendor", request);
  assert.equal(result.end, "2027-03-14T23:59:59.999+05:30");
  assert.equal(admin.tables.vendors[0].period_end, undefined);
  const update = { action: "manage_offers", code, active: false, starts_on: "2026-12-24", ends_on: "2027-01-15" };
  assert.ok((await offerAction(admin, "ops", "operations", update)).error);
  await offerAction(admin, "admin", "admin", update);
  assert.match((await offerAction(admin, "u", "vendor", request)).error, /unavailable/);
  const paid = await confirmVendorSubscriptionPayment(admin, { paymentLinkId: "link", razorpayPaymentId: "pay", amountPaise: 50000 });
  assert.equal(paid.ok, true);
  assert.equal(admin.tables.vendor_subscription_payments[0].offer_code, null);
  assert.equal(paid.periodEnd, addBillingCycleDuration(paid.periodStart, "monthly", true).toISOString());
});

test("Onboarding offers survive verification, replacement emailed links and repeated payment callbacks", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T11:47:37.814Z") });
  for (const [code, cycle, end] of [
    ["WELCOME2027", "monthly", "2027-03-14T18:29:59.999Z"],
    ["QUARTERPLUS1", "quarterly", "2027-04-28T11:47:37.000Z"],
    ["HALFYEARPLUS2", "half_yearly", "2027-08-28T11:47:37.000Z"],
    ["ANNUALPLUS3", "yearly", "2028-03-28T11:47:37.000Z"],
  ]) {
    const draft = { user_id: "u", vendor_id: null, billing_cycle: cycle, details_json: { expiryDate: "2027-08-06" } };
    const admin = createMockAdmin({
      vendor_onboarding_drafts: [draft],
      vendor_subscription_offers: [{ code, active: true, starts_on: "2026-12-24", ends_on: "2027-01-15" }],
    });
    const preview = await offerAction(admin, "u", "vendor", { action: "draft_offer", cycle, code });
    assert.equal(Date.parse(preview.end), Date.parse(end));
    const saved = admin.tables.vendor_onboarding_drafts[0];
    assert.equal(saved.details_json.subscriptionOffer, code);
    saved.vendor_id = "v";
    admin.tables.vendors.push({ id: "v", owner_id: "u", verification_status: "verified" });
    const purchase = { vendor_id: "v", user_id: "u", billing_cycle: cycle, change_type: "onboarding",
      amount_paise: 50000, plan_code: "crave" };
    for (const id of ["old", "new"]) {
      const offer_code = await onboardingOffer(admin, purchase, new Date());
      assert.equal(offer_code, code);
      admin.tables.vendor_subscription_payments.push({ ...purchase, id, payment_link_id: id,
        payment_reference: id, offer_code, status: id === "old" ? "expired" : "pending" });
    }
    assert.equal(admin.tables.vendors[0].period_end, undefined);
    const stale = await offerAction(admin, "u", "vendor", { action: "bind_offer", reference: "new", code: "" });
    assert.ok(stale.error);
    const callback = { paymentLinkId: "new", razorpayPaymentId: "pay", amountPaise: 50000 };
    assert.equal((await confirmVendorSubscriptionPayment(admin, callback)).ok, true);
    assert.equal((await confirmVendorSubscriptionPayment(admin, callback)).alreadyPaid, true);
    const paid = admin.tables.vendor_subscription_payments[1];
    assert.equal(paid.offer_code, code);
    assert.equal(Date.parse(paid.period_end), Date.parse(end));
    assert.equal(admin.tables.vendors[0].period_end, paid.period_end);
    assert.equal(admin.tables.vendors[0].subscription_expires_at, paid.period_end);
    assert.equal(saved.details_json.expiryDate, "2027-08-06");
  }
});

test("First monthly access lasts exactly 35 days once, then 30 days for early and expired renewals", async t => {
  const start = Date.parse("2027-01-31T19:15:00.123Z");
  const day = 86400000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const admin = createMockAdmin({
    vendors: [{ id: "new", owner_id: "owner", verification_status: "verified" }],
  });
  const pay = async (id, change) => {
    const row = { id, first_month_bonus: false, vendor_id: "new", user_id: "owner", billing_cycle: "monthly", plan_code: "thrive",
      change_type: change, payment_link_id: id, amount_paise: 94282, status: "pending" };
    admin.tables.vendor_subscription_payments.push(row);
    const args = { paymentLinkId: id, razorpayPaymentId: "paid_" + id, amountPaise: 94282 };
    const receipt = await confirmVendorSubscriptionPayment(admin, args);
    assert.equal(receipt.ok, true);
    assert.equal((await confirmVendorSubscriptionPayment(admin, args)).alreadyPaid, true);
    assert.equal(admin.tables.vendors[0].subscription_expires_at, receipt.periodEnd);
    return Date.parse(receipt.periodEnd);
  };
  assert.equal(await pay("first", "onboarding"), start + 35 * day);
  assert.equal(admin.tables.vendors[0].marketplace_visible, false);
  t.mock.timers.setTime(start + 32 * day);
  assert.equal(await pay("early", "renewal"), start + 65 * day);
  t.mock.timers.setTime(start + 70 * day);
  assert.equal(await pay("expired", "renewal"), start + 100 * day);
  assert.deepEqual(admin.tables.vendor_subscription_payments.filter(p => p.first_month_bonus).map(p => p.id), ["first"]);
  assert.equal(addBillingCycleDuration(new Date(start), "monthly").getTime(), start + 30 * day);
});

test("Every subscription plan gets 35 days without an offer or a bonus column", async t => {
  const now = Date.parse("2027-02-01T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  for (const plan of ["taster", "crave", "thrive", "crown"]) {
    const admin = createMockAdmin({
      vendors: [{ id: "v", owner_id: "u" }],
      vendor_subscription_payments: [{
        id: "p", vendor_id: "v", user_id: "u", change_type: "onboarding",
        billing_cycle: "monthly", plan_code: plan, payment_link_id: "link",
        status: "pending", offer_code: null, amount_paise: 49900,
      }],
    });
    const receipt = await confirmVendorSubscriptionPayment(admin, { paymentLinkId: "link", razorpayPaymentId: "pay" });
    assert.equal(receipt.ok, true);
    const payment = admin.tables.vendor_subscription_payments[0];
    assert.equal("first_month_bonus" in payment, false);
    assert.equal(Date.parse(payment.period_end), now + 35 * 86400000);
    assert.equal(admin.tables.vendors[0].subscription_expires_at, payment.period_end);
  }
});

test("Exempt monthly Taster starts once on activation and preserves paid promotional dates", async () => {
  const vendor = {
    id: "v", vendor_kind: "subscription", vendor_plans: { code: "taster" }, billing_cycle: "monthly",
    activated_at: "2027-01-01T12:30:00Z", period_start: null, period_end: null, subscription_started_at: null,
    subscription_expires_at: null, subscription_renewed_at: null, marketplace_visible: false,
  };
  const admin = createMockAdmin({ vendors: [vendor] });
  await startExemptTasterMonth(admin, "v");
  assert.equal(admin.tables.vendors[0].period_end, "2027-02-05T12:30:00.000Z");
  admin.tables.vendors[0].activated_at = "2027-01-07T12:30:00Z";
  await startExemptTasterMonth(admin, "v");
  assert.equal(admin.tables.vendors[0].subscription_expires_at, "2027-02-05T12:30:00.000Z");
  assert.equal(admin.tables.vendors[0].marketplace_visible, false);
  const promo = offerEnd("WELCOME2027", vendor.activated_at);
  admin.tables.vendors[0].period_end = promo;
  await startExemptTasterMonth(admin, "v");
  assert.equal(admin.tables.vendors[0].period_end, promo);
});

test("Welcome eligibility follows the confirmed purchase instant across midnight IST", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-15T18:31:00Z") });
  for (const [time, eligible] of [["18:29:59", true], ["18:30:00", false]]) {
    const purchase = Date.parse("2027-01-15T" + time + "Z");
    const admin = createMockAdmin({
      vendors: [{ id: "v", owner_id: "u" }],
      vendor_subscription_offers: [{ code: "WELCOME2027", active: true, starts_on: "2026-12-24", ends_on: "2027-01-15" }],
      vendor_subscription_payments: [{ id: "p", vendor_id: "v", user_id: "u", plan_code: "crown",
        billing_cycle: "monthly", payment_link_id: "link", change_type: "onboarding", offer_code: "WELCOME2027",
        status: "pending", amount_paise: 99900 }],
    });
    const args = { paymentLinkId: "link", razorpayPaymentId: "pay", providerPaidAtSeconds: purchase / 1000 };
    const result = await confirmVendorSubscriptionPayment(admin, args);
    assert.equal(Date.parse(result.periodEnd), eligible ? Date.parse("2027-03-14T23:59:59.999+05:30") : purchase + 35 * 86400000);
    assert.equal((await confirmVendorSubscriptionPayment(admin, args)).periodEnd, result.periodEnd);
  }
});
