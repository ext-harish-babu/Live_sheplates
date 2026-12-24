import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getZohoConfig, sanitizeZohoError, toSafeZohoConfigSummary } from "../lib/zoho-config.ts";
import {
  mapCustomerOrderBillingToZoho,
  mapP0ActivationBillingToZoho,
  mapVendorSubscriptionBillingToZoho,
  ZOHO_ACCOUNTING_MAPPING_CATALOG,
} from "../lib/zoho-billing-mapper.ts";
import {
  computeRetryBackoffMs,
  createMockZohoWriteTransport,
  enqueueZohoBillingSync,
  getZohoSyncDashboardData,
  processZohoSyncOutbox,
  retryZohoOutboxRecord,
  ZohoSyncTransportError,
} from "../lib/zoho-books-sync.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const TEST_ENV = {
  ZOHO_CLIENT_ID: "1000.TESTCLIENTID",
  ZOHO_CLIENT_SECRET: "secret-zoho-client-value-xyz",
  ZOHO_ORGANIZATION_ID: "60012345678",
  ZOHO_REFRESH_TOKEN: "1000.secret-refresh-token-value-xyz",
  ZOHO_REDIRECT_URI: "http://localhost:3000/api/zoho/callback",
  ZOHO_ACCOUNTS_URL: "https://accounts.zoho.in",
  ZOHO_API_BASE_URL: "https://www.zohoapis.in/books/v3",
  ZOHO_SYNC_ENABLED: "false",
  ZOHO_SYNC_MODE: "mock",
  ZOHO_SYNC_VENDOR_SUBSCRIPTIONS: "true",
  ZOHO_SYNC_P0_ACTIVATION: "true",
  ZOHO_SYNC_CUSTOMER_ORDERS: "false",
  ZOHO_SYNC_REFUNDS_AND_PAYOUTS: "false",
  ZOHO_SEND_EMAIL_INVOICES: "false",
};

/**
 * Lightweight in-memory Supabase Admin mock implementing exact table semantics for
 * `zoho_billing_sync_outbox`, `zoho_contact_mappings`, and `audit_logs`.
 */
function createMockAdminDb() {
  let seq = 1;
  const tables = {
    zoho_billing_sync_outbox: [],
    zoho_contact_mappings: [],
    audit_logs: [],
  };

  function makeChain(tableName) {
    const rows = tables[tableName] || (tables[tableName] = []);
    const state = {
      filters: [],
      notFilters: [],
      lteFilters: [],
      inFilters: [],
      orderBy: null,
      limitCount: null,
      head: false,
      countExact: false,
      op: "select",
      payload: null,
      conflictCols: null,
    };

    const applyFilters = (list) =>
      list.filter((r) => {
        for (const [k, v] of state.filters) {
          if (r[k] !== v) return false;
        }
        for (const [k, v] of state.inFilters) {
          if (!v.includes(r[k])) return false;
        }
        for (const [k, op, val] of state.notFilters) {
          if (op === "is" && val === null && (r[k] === null || r[k] === undefined)) return false;
        }
        for (const [k, val] of state.lteFilters) {
          if (String(r[k] || "") > String(val)) return false;
        }
        return true;
      });

    const execute = async () => {
      if (state.op === "insert") {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        for (const item of items) {
          if (tableName === "zoho_billing_sync_outbox") {
            if (rows.some((r) => r.idempotency_key === item.idempotency_key)) {
              return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
            }
          }
          rows.push({
            id: item.id || `row-${seq++}`,
            retry_count: 0,
            max_retries: 5,
            next_retry_at: item.next_retry_at || "1970-01-01T00:00:00.000Z",
            ...item,
          });
        }
        return { data: items, error: null };
      }

      if (state.op === "upsert") {
        const item = state.payload;
        if (tableName === "zoho_contact_mappings") {
          const existing = rows.find(
            (r) =>
              r.zoho_organization_id === item.zoho_organization_id &&
              r.sheplates_entity_type === item.sheplates_entity_type &&
              r.sheplates_entity_id === item.sheplates_entity_id &&
              r.sync_mode === item.sync_mode,
          );
          if (existing) {
            Object.assign(existing, item);
            return { data: existing, error: null };
          }
        }
        const inserted = { id: `row-${seq++}`, ...item };
        rows.push(inserted);
        return { data: inserted, error: null };
      }

      if (state.op === "update") {
        const matched = applyFilters(rows);
        for (const r of matched) {
          Object.assign(r, state.payload);
        }
        return { data: matched, error: null };
      }

      let matched = applyFilters(rows);
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        matched = [...matched].sort((a, b) => {
          const cmp = String(a[col] || "").localeCompare(String(b[col] || ""));
          return ascending ? cmp : -cmp;
        });
      }
      if (state.head && state.countExact) {
        return { data: null, count: matched.length, error: null };
      }
      if (state.limitCount !== null) {
        matched = matched.slice(0, state.limitCount);
      }
      return { data: matched, count: matched.length, error: null };
    };

    const chain = {
      select(_cols, opts) {
        if (opts?.head) state.head = true;
        if (opts?.count === "exact") state.countExact = true;
        return chain;
      },
      insert(payload) {
        state.op = "insert";
        state.payload = payload;
        return chain;
      },
      upsert(payload, opts) {
        state.op = "upsert";
        state.payload = payload;
        state.conflictCols = opts?.onConflict || null;
        return chain;
      },
      update(payload) {
        state.op = "update";
        state.payload = payload;
        return chain;
      },
      eq(col, val) {
        state.filters.push([col, val]);
        return chain;
      },
      in(col, vals) {
        state.inFilters.push([col, vals]);
        return chain;
      },
      not(col, op, val) {
        state.notFilters.push([col, op, val]);
        return chain;
      },
      lte(col, val) {
        state.lteFilters.push([col, val]);
        return chain;
      },
      order(col, opts) {
        state.orderBy = { col, ascending: opts?.ascending !== false };
        return chain;
      },
      limit(n) {
        state.limitCount = n;
        return chain;
      },
      async maybeSingle() {
        const res = await execute();
        if (res.error) return res;
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      },
    };
    return chain;
  }

  return {
    tables,
    from(tableName) {
      return makeChain(tableName);
    },
  };
}

test("mappers separate platform revenue, vendor payable, and taxes accurately in INR", () => {
  const sub = mapVendorSubscriptionBillingToZoho({
    paymentId: "sub-pay-1",
    vendorId: "11111111-1111-1111-1111-111111111111",
    vendorName: "Lakshmi Homemade Foods",
    vendorEmail: "lakshmi@example.com",
    vendorGstin: "33ABCDE1234F1Z5",
    planCode: "thrive",
    billingCycle: "quarterly",
    changeType: "onboarding",
    baseAmountInr: 2397,
    gstPercent: 18,
    gstAmountInr: 431.46,
    totalAmountInr: 2828.46,
    razorpayPaymentId: "pay_SubQtr001",
    paidAt: "2026-12-24T06:00:00.000Z",
  });

  assert.equal(sub.transactionType, "vendor_subscription");
  assert.equal(sub.grossAmountInr, 2828.46);
  assert.equal(sub.platformRevenueInr, 2397);
  assert.equal(sub.vendorPayableInr, 0);
  assert.equal(sub.taxAmountInr, 431.46);
  assert.equal(sub.contact.gstTreatment, "business_gst");
  assert.equal(sub.sendInvoiceEmail, false);
  assert.equal(sub.approvalRequired, false);

  const p0 = mapP0ActivationBillingToZoho({
    paymentId: "p0-pay-1",
    vendorId: "22222222-2222-2222-2222-222222222222",
    vendorName: "Anand Taster Kitchen",
    businessEmail: "anand@example.com",
    planCode: "taster",
    paymentReference: "P0-REF-9001",
    baseAmountInr: 299,
    gstPercent: 18,
    gstAmountInr: 53.82,
    totalAmountInr: 352.82,
    razorpayPaymentId: "pay_P0Act001",
    paidAt: "2026-12-24T06:10:00.000Z",
  });

  assert.equal(p0.transactionType, "p0_activation");
  assert.equal(p0.grossAmountInr, 352.82);
  assert.equal(p0.platformRevenueInr, 299);
  assert.equal(p0.vendorPayableInr, 0);
  assert.equal(p0.taxAmountInr, 53.82);
  assert.equal(p0.approvalRequired, false);

  // Customer order: full GMV MUST NOT be treated as platform revenue; Section 9(5) preserves SAC 996331 and invoiceNo
  const order = mapCustomerOrderBillingToZoho({
    orderId: "33333333-3333-3333-3333-333333333333",
    orderNumber: "SP-TEST-101",
    sheplatesInvoiceNumber: "SP/26-27/0042",
    customerId: "44444444-4444-4444-4444-444444444444",
    customerName: "Priya R",
    customerEmail: "priya@example.com",
    vendorId: "11111111-1111-1111-1111-111111111111",
    vendorName: "Lakshmi Homemade Foods",
    vendorCategory: "Home Chef",
    gstMode: "platform",
    gstRatePercent: 5,
    subtotalInr: 400,
    gstAmountInr: 20,
    deliveryFeeInr: 30,
    discountAmountInr: 0,
    totalAmountInr: 450,
    commissionPercent: 15,
    commissionAmountInr: 60,
    vendorPayoutInr: 340,
    razorpayPaymentId: "pay_Ord001",
    customerOrdersSyncEnabled: false,
    items: [{ name: "Millet Lunch Meal", quantity: 2, customerPrice: 200 }],
  });

  assert.equal(order.sheplatesInvoiceNumber, "SP/26-27/0042");
  assert.equal(order.sheplatesInvoiceKind, "section_9_5");
  assert.equal(order.sacHsnCode, "996331");
  assert.equal(order.grossAmountInr, 450);
  assert.equal(order.platformRevenueInr, 60);
  assert.equal(order.vendorPayableInr, 340);
  assert.equal(order.deliveryFeeInr, 30);
  assert.equal(order.taxAmountInr, 20);
  assert.equal(order.approvalRequired, true);
});

test("mock transport syncs subscription & P0 payments idempotently, creates contact once, and records invoice + payment", async () => {
  const admin = createMockAdminDb();
  const config = getZohoConfig({ env: TEST_ENV });
  const store = { contacts: [], invoices: [], payments: [] };
  const transport = createMockZohoWriteTransport({ store });

  const sub1 = mapVendorSubscriptionBillingToZoho({
    paymentId: "sub-pay-1",
    vendorId: "11111111-1111-1111-1111-111111111111",
    vendorName: "Lakshmi Homemade Foods",
    vendorEmail: "lakshmi@example.com",
    planCode: "crave",
    billingCycle: "monthly",
    changeType: "onboarding",
    baseAmountInr: 699,
    gstPercent: 18,
    gstAmountInr: 125.82,
    totalAmountInr: 824.82,
    razorpayPaymentId: "pay_Sub001",
  });

  // 1. Enqueue twice (duplicate webhook / confirm simulation) -> deduped cleanly
  const firstEnqueue = await enqueueZohoBillingSync(admin, sub1, { config, paymentStatus: "paid" });
  const dupEnqueue = await enqueueZohoBillingSync(admin, sub1, { config, paymentStatus: "paid" });
  assert.equal(firstEnqueue.queued, true);
  assert.equal(dupEnqueue.queued, false);
  assert.equal(dupEnqueue.deduped, true);
  assert.equal(admin.tables.zoho_billing_sync_outbox.length, 1);

  // 2. Process outbox -> creates contact, invoice, payment
  const batch1 = await processZohoSyncOutbox(admin, { transport, config, nowMs: 1_700_000_000_000 });
  assert.equal(batch1.processed, 1);
  assert.equal(batch1.synced, 1);
  assert.equal(batch1.failed, 0);
  assert.equal(store.contacts.length, 1);
  assert.equal(store.invoices.length, 1);
  assert.equal(store.payments.length, 1);
  assert.equal(store.invoices[0].sentEmail, false);

  // 3. Enqueue second renewal for SAME vendor -> reuses cached zoho_contact_mappings without creating duplicate contact
  const sub2 = mapVendorSubscriptionBillingToZoho({
    paymentId: "sub-pay-2",
    vendorId: "11111111-1111-1111-1111-111111111111",
    vendorName: "Lakshmi Homemade Foods",
    vendorEmail: "lakshmi@example.com",
    planCode: "crave",
    billingCycle: "monthly",
    changeType: "renewal",
    baseAmountInr: 699,
    gstPercent: 18,
    gstAmountInr: 125.82,
    totalAmountInr: 824.82,
    razorpayPaymentId: "pay_Sub002",
  });
  await enqueueZohoBillingSync(admin, sub2, { config, paymentStatus: "paid" });
  const batch2 = await processZohoSyncOutbox(admin, { transport, config, nowMs: 1_700_000_010_000 });
  assert.equal(batch2.synced, 1);
  assert.equal(store.contacts.length, 1);
  assert.equal(store.invoices.length, 2);
  assert.equal(store.payments.length, 2);

  // 4. Dashboard counters reflect 2 synced rows
  const dash = await getZohoSyncDashboardData(admin, { includeRecords: true });
  assert.equal(dash.metrics.migrationApplied, true);
  assert.equal(dash.metrics.syncedCount, 2);
  assert.equal(dash.metrics.pendingCount, 0);
  assert.equal(dash.records.length, 2);
});

test("rejects failed or pending payments and holds awaiting_approval customer orders safely", async () => {
  const admin = createMockAdminDb();
  const config = getZohoConfig({ env: TEST_ENV });
  const store = { contacts: [], invoices: [], payments: [] };
  const transport = createMockZohoWriteTransport({ store });

  const p0 = mapP0ActivationBillingToZoho({
    paymentId: "p0-failed-1",
    vendorId: "22222222-2222-2222-2222-222222222222",
    vendorName: "Test Taster",
    businessEmail: "taster@example.com",
    planCode: "taster",
    paymentReference: "P0-FAIL-1",
    baseAmountInr: 299,
    gstPercent: 18,
    gstAmountInr: 53.82,
    totalAmountInr: 352.82,
    razorpayPaymentId: "pay_Fail1",
  });

  const failedRes = await enqueueZohoBillingSync(admin, p0, { config, paymentStatus: "failed" });
  const pendingRes = await enqueueZohoBillingSync(admin, p0, { config, paymentStatus: "pending" });
  assert.equal(failedRes.queued, false);
  assert.equal(pendingRes.queued, false);
  assert.equal(admin.tables.zoho_billing_sync_outbox.length, 0);

  // Zero-rupee covered schedule delivery child must also skip
  const coveredChild = mapCustomerOrderBillingToZoho({
    orderId: "55555555-5555-5555-5555-555555555555",
    orderNumber: "SP-CHILD-0",
    sheplatesInvoiceNumber: "SP/26-27/0099",
    customerId: "44444444-4444-4444-4444-444444444444",
    vendorId: "11111111-1111-1111-1111-111111111111",
    gstMode: "none",
    subtotalInr: 0,
    gstAmountInr: 0,
    deliveryFeeInr: 0,
    discountAmountInr: 0,
    totalAmountInr: 0,
    commissionPercent: 0,
    commissionAmountInr: 0,
    vendorPayoutInr: 0,
    razorpayPaymentId: "COVERED-PARENT-1",
  });
  const zeroRes = await enqueueZohoBillingSync(admin, coveredChild, { config, paymentStatus: "paid" });
  assert.equal(zeroRes.queued, false);

  // Customer order with ZOHO_SYNC_CUSTOMER_ORDERS=false is enqueued as awaiting_approval & NOT posted to Zoho
  const order = mapCustomerOrderBillingToZoho({
    orderId: "66666666-6666-6666-6666-666666666666",
    orderNumber: "SP-ORD-202",
    sheplatesInvoiceNumber: "SP/26-27/0202",
    customerId: "44444444-4444-4444-4444-444444444444",
    vendorId: "11111111-1111-1111-1111-111111111111",
    gstMode: "none",
    subtotalInr: 200,
    gstAmountInr: 0,
    deliveryFeeInr: 20,
    discountAmountInr: 0,
    totalAmountInr: 220,
    commissionPercent: 10,
    commissionAmountInr: 20,
    vendorPayoutInr: 180,
    razorpayPaymentId: "pay_Cust202",
    customerOrdersSyncEnabled: false,
  });
  const orderQueued = await enqueueZohoBillingSync(admin, order, { config, paymentStatus: "paid" });
  assert.equal(orderQueued.queued, true);
  assert.equal(orderQueued.syncStatus, "awaiting_approval");

  const batch = await processZohoSyncOutbox(admin, { transport, config });
  assert.equal(batch.synced, 0);
  assert.equal(store.invoices.length, 0);
  assert.equal(store.payments.length, 0);
});

test("handles API timeout, 429 rate-limit backoff, ambiguous invoice reconciliation, and manual retry", async () => {
  const admin = createMockAdminDb();
  const config = getZohoConfig({ env: TEST_ENV });
  const store = { contacts: [], invoices: [], payments: [] };
  const backingMock = createMockZohoWriteTransport({ store });

  let createAttempts = 0;
  let forceRateLimit = true;

  const flakyTransport = {
    mode: "mock",
    findContact: backingMock.findContact,
    createContact: backingMock.createContact,
    findInvoiceByReference: backingMock.findInvoiceByReference,
    findPaymentByReference: backingMock.findPaymentByReference,
    recordPayment: backingMock.recordPayment,
    async createInvoice(args) {
      createAttempts += 1;
      if (forceRateLimit && createAttempts === 1) {
        // Simulate ambiguous failure AFTER Zoho already saved the invoice remotely, plus 429 Retry-After
        await backingMock.createInvoice(args);
        throw new ZohoSyncTransportError("ZOHO_RATE_LIMIT", "Zoho API 429 rate limit exceeded.", {
          status: 429,
          retryable: true,
          retryAfterSeconds: 45,
        });
      }
      return backingMock.createInvoice(args);
    },
  };

  const p0 = mapP0ActivationBillingToZoho({
    paymentId: "p0-retry-1",
    vendorId: "77777777-7777-7777-7777-777777777777",
    vendorName: "Retry Test Kitchen",
    businessEmail: "retry@example.com",
    planCode: "taster",
    paymentReference: "P0-RETRY-1",
    baseAmountInr: 299,
    gstPercent: 18,
    gstAmountInr: 53.82,
    totalAmountInr: 352.82,
    razorpayPaymentId: "pay_Retry001",
  });

  await enqueueZohoBillingSync(admin, p0, { config, paymentStatus: "paid" });
  const firstRun = await processZohoSyncOutbox(admin, {
    transport: flakyTransport,
    config,
    nowMs: 1_700_000_000_000,
  });
  assert.equal(firstRun.failed, 1);

  const row = admin.tables.zoho_billing_sync_outbox[0];
  assert.equal(row.sync_status, "failed");
  assert.equal(row.retry_count, 1);
  assert.equal(row.last_error_code, "ZOHO_RATE_LIMIT");
  assert.equal(computeRetryBackoffMs(1, 45), 45_000);
  assert.ok(computeRetryBackoffMs(2) >= 120_000);

  // Manual retry reconciles the already-created invoice via findInvoiceByReference without creating a duplicate invoice
  forceRateLimit = false;
  const retryRes = await retryZohoOutboxRecord(admin, row.id, "super-admin-1", {
    transport: flakyTransport,
    config,
    nowMs: 1_700_000_060_000,
  });
  assert.equal(retryRes.status, "synced");
  assert.equal(createAttempts, 1); // Did NOT call createInvoice a second time!
  assert.equal(store.invoices.length, 1);
  assert.equal(store.payments.length, 1);
  assert.equal(admin.tables.audit_logs.length, 1);
});

test("security: secrets never leak in logs, config summaries, or disabled cron endpoint", async () => {
  const config = getZohoConfig({ env: TEST_ENV });
  const sanitized = sanitizeZohoError(
    `Failed using ${TEST_ENV.ZOHO_CLIENT_SECRET} and refresh_token=${TEST_ENV.ZOHO_REFRESH_TOKEN}`,
    [config.clientSecret, config.refreshToken],
  );
  assert.equal(sanitized.includes(TEST_ENV.ZOHO_CLIENT_SECRET), false);
  assert.equal(sanitized.includes(TEST_ENV.ZOHO_REFRESH_TOKEN), false);

  const safeSummary = JSON.stringify(toSafeZohoConfigSummary(config));
  assert.equal(safeSummary.includes(TEST_ENV.ZOHO_CLIENT_SECRET), false);
  assert.equal(safeSummary.includes(TEST_ENV.ZOHO_REFRESH_TOKEN), false);

  // Verify mapping catalog explicitly documents pending approvals & disables refunds/payouts by default
  assert.ok(ZOHO_ACCOUNTING_MAPPING_CATALOG.length >= 5);
  const refundEntry = ZOHO_ACCOUNTING_MAPPING_CATALOG.find((e) => e.sheplatesType.includes("Refunds"));
  assert.ok(refundEntry);
  assert.equal(refundEntry.phase2MockSyncEnabled, false);

  // Verify protected API routes enforce requireSuperAdmin / x-cron-secret and disabled sync guard
  const [syncRouteSrc, cronRouteSrc] = await Promise.all([
    fs.readFile(path.join(root, "app/api/zoho/sync/route.ts"), "utf8"),
    fs.readFile(path.join(root, "app/api/cron/zoho-sync/route.ts"), "utf8"),
  ]);
  assert.match(syncRouteSrc, /requireSuperAdmin\(request\)/);
  assert.match(cronRouteSrc, /x-cron-secret/);
  assert.match(cronRouteSrc, /if\s*\(!config\.syncEnabled\)/);
});
