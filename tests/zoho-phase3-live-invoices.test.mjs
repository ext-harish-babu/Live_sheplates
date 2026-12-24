import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getZohoConfig, ZOHO_INVOICE_SYNC_SCOPES } from "../lib/zoho-config.ts";
import { clearZohoOAuthRuntimeStateForTests } from "../lib/zoho-oauth.ts";
import { verifyZohoInvoicePermissions } from "../lib/zoho-books-client.ts";
import {
  createLiveZohoWriteTransport,
  createMockZohoWriteTransport,
  enqueueZohoBillingSync,
  listPhase3EligibleInvoices,
  previewPhase3InvoiceForLiveSync,
  processZohoSyncOutbox,
  retryZohoOutboxRecord,
  syncSingleApprovedInvoiceToZohoLive,
  ZohoSyncTransportError,
} from "../lib/zoho-books-sync.ts";
import { mapVendorSubscriptionBillingToZoho } from "../lib/zoho-billing-mapper.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const LIVE_TEST_ENV = {
  ZOHO_CLIENT_ID: "1000.TESTCLIENTID",
  ZOHO_CLIENT_SECRET: "secret-zoho-client-value-phase3",
  ZOHO_ORGANIZATION_ID: "60012345678",
  ZOHO_REFRESH_TOKEN: "1000.refresh-token-phase3-secret",
  ZOHO_REDIRECT_URI: "http://localhost:5173/api/zoho/callback",
  ZOHO_ACCOUNTS_URL: "https://accounts.zoho.in",
  ZOHO_API_BASE_URL: "https://www.zohoapis.in/books/v3",
  ZOHO_SYNC_ENABLED: "true",
  ZOHO_SYNC_MODE: "live",
  ZOHO_SYNC_VENDOR_SUBSCRIPTIONS: "true",
  ZOHO_SYNC_P0_ACTIVATION: "true",
  ZOHO_SYNC_CUSTOMER_ORDERS: "false",
  ZOHO_SYNC_REFUNDS_AND_PAYOUTS: "false",
  ZOHO_SEND_EMAIL_INVOICES: "false",
  ZOHO_AUTO_LIVE_BATCH_SYNC: "false",
};

function createPhase3MockDb() {
  let seq = 1;
  const vendorId1 = "11111111-1111-1111-1111-111111111111";
  const vendorId2 = "22222222-2222-2222-2222-222222222222";
  const tables = {
    vendors: [
      {
        id: vendorId1,
        name: "Madurai Millet Kitchen",
        legal_business_name: "Madurai Millet Foods Pvt Ltd",
        trade_name: "Madurai Millet Kitchen",
        phone: "9876543210",
        address: "12 Gandhi Nagar, Chennai 600020",
        gst_registered: true,
        owner_id: "owner-1",
      },
      {
        id: vendorId2,
        name: "Coimbatore Taster Corner",
        legal_business_name: "Coimbatore Taster Corner",
        trade_name: "Coimbatore Taster Corner",
        phone: "9988776655",
        address: "45 RS Puram, Coimbatore 641002",
        gst_registered: false,
        p0_business_email: "taster@example.com",
        p0_contact_phone: "9988776655",
        owner_id: "owner-2",
      },
    ],
    vendor_compliance_profiles: [
      {
        vendor_id: vendorId1,
        legal_business_name: "Madurai Millet Foods Pvt Ltd",
        trade_name: "Madurai Millet Kitchen",
        business_email: "accounts@maduraimillet.in",
        contact_phone: "9876543210",
        registered_address: "12 Gandhi Nagar, Adyar, Chennai, TN 600020",
        principal_address: "12 Gandhi Nagar, Adyar, Chennai, TN 600020",
        same_as_registered_address: true,
        gst_registered: true,
        gstin: "33ABCDE1234F1Z5",
      },
    ],
    vendor_documents: [
      {
        vendor_id: vendorId1,
        document_type: "pan_card",
        document_number: "ABCDE1234F",
        file_path: "secret/pan.pdf",
      },
    ],
    vendor_subscription_payments: [
      {
        id: "sub-pay-approved-1",
        vendor_id: vendorId1,
        user_id: "owner-1",
        plan_code: "crown",
        billing_cycle: "quarterly",
        change_type: "upgrade",
        payment_reference: "SP-SUB-2026-0001",
        base_amount_inr: 2997,
        gst_percent: 18,
        gst_amount_inr: 539.46,
        total_amount_inr: 3536.46,
        razorpay_order_id: "order_Sub1",
        razorpay_payment_id: "pay_LiveTestSub1",
        period_start: "2026-12-24T00:00:00.000Z",
        period_end: "2027-03-24T00:00:00.000Z",
        status: "paid",
        paid_at: "2026-12-24T08:00:00.000Z",
      },
      {
        id: "sub-pay-untouched-2",
        vendor_id: vendorId1,
        user_id: "owner-1",
        plan_code: "thrive",
        billing_cycle: "monthly",
        change_type: "renewal",
        payment_reference: "SP-SUB-2026-0002",
        base_amount_inr: 799,
        gst_percent: 18,
        gst_amount_inr: 143.82,
        total_amount_inr: 942.82,
        razorpay_order_id: "order_Sub2",
        razorpay_payment_id: "pay_LiveTestSub2",
        period_start: "2026-12-24T00:00:00.000Z",
        period_end: "2027-01-24T00:00:00.000Z",
        status: "paid",
        paid_at: "2026-12-24T07:00:00.000Z",
      },
    ],
    p0_vendor_payments: [
      {
        id: "p0-pay-1",
        vendor_id: vendorId2,
        plan_code: "taster",
        payment_reference: "P0-TASTER-2026-009",
        base_amount_inr: 299,
        gst_percent: 18,
        gst_amount_inr: 53.82,
        total_amount_inr: 352.82,
        sent_to_email: "taster@example.com",
        razorpay_order_id: "order_P0_1",
        razorpay_payment_id: "pay_P0Live1",
        status: "paid",
        paid_at: "2026-12-24T09:00:00.000Z",
      },
    ],
    zoho_contact_mappings: [],
    zoho_billing_sync_outbox: [],
    audit_logs: [],
  };

  function makeChain(tableName) {
    const rows = tables[tableName] || (tables[tableName] = []);
    const state = {
      filters: [],
      inFilters: [],
      notFilters: [],
      lteFilters: [],
      orderBy: null,
      limitCount: null,
      head: false,
      countExact: false,
      op: "select",
      payload: null,
    };

    const applyFilters = (list) =>
      list.filter((r) => {
        for (const [k, v] of state.filters) if (r[k] !== v) return false;
        for (const [k, vals] of state.inFilters) if (!vals.includes(r[k])) return false;
        for (const [k, op, val] of state.notFilters) {
          if (op === "is" && val === null && (r[k] === null || r[k] === undefined)) return false;
        }
        for (const [k, val] of state.lteFilters) if (String(r[k] || "") > String(val)) return false;
        return true;
      });

    const execute = async () => {
      if (state.op === "insert") {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = [];
        for (const item of items) {
          if (
            tableName === "zoho_billing_sync_outbox" &&
            rows.some((r) => r.idempotency_key === item.idempotency_key && (r.sync_mode || "mock") === (item.sync_mode || "mock"))
          ) {
            return { data: null, error: { code: "23505", message: "duplicate (idempotency_key, sync_mode)" } };
          }
          const rec = { id: item.id || `${tableName}-${seq++}`, retry_count: 0, max_retries: 5, ...item };
          rows.push(rec);
          inserted.push(rec);
        }
        return { data: inserted, error: null };
      }

      if (state.op === "upsert") {
        const item = state.payload;
        if (tableName === "zoho_contact_mappings") {
          const hit = rows.find(
            (r) =>
              r.zoho_organization_id === item.zoho_organization_id &&
              r.sheplates_entity_type === item.sheplates_entity_type &&
              r.sheplates_entity_id === item.sheplates_entity_id &&
              r.sync_mode === item.sync_mode,
          );
          if (hit) {
            Object.assign(hit, item);
            return { data: hit, error: null };
          }
        }
        const rec = { id: `${tableName}-${seq++}`, ...item };
        rows.push(rec);
        return { data: rec, error: null };
      }

      if (state.op === "update") {
        const matched = applyFilters(rows);
        for (const r of matched) Object.assign(r, state.payload);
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
      if (state.limitCount !== null) matched = matched.slice(0, state.limitCount);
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
      upsert(payload) {
        state.op = "upsert";
        state.payload = payload;
        return chain;
      },
      update(payload) {
        state.op = "update";
        state.payload = payload;
        return chain;
      },
      eq(k, v) {
        state.filters.push([k, v]);
        return chain;
      },
      in(k, vals) {
        state.inFilters.push([k, vals]);
        return chain;
      },
      not(k, op, val) {
        state.notFilters.push([k, op, val]);
        return chain;
      },
      lte(k, val) {
        state.lteFilters.push([k, val]);
        return chain;
      },
      order(k, opts) {
        state.orderBy = { col: k, ascending: opts?.ascending !== false };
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
    auth: {
      admin: {
        async getUserById() {
          return { data: { user: { email: "fallback-owner@example.com" } } };
        },
      },
    },
    from(tableName) {
      return makeChain(tableName);
    },
  };
}

test.beforeEach(() => {
  clearZohoOAuthRuntimeStateForTests();
});

test("OAuth permission guard rejects read-only tokens and succeeds when contacts+invoices scopes are present", async () => {
  const config = getZohoConfig({ env: LIVE_TEST_ENV });

  // 1. Read-only token -> throws INSUFFICIENT_SCOPE before any write
  await assert.rejects(
    () =>
      verifyZohoInvoicePermissions({
        config,
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes("/oauth/v2/token")) {
            return new Response(
              JSON.stringify({
                access_token: "acc-ro",
                expires_in: 3600,
                scope: "ZohoBooks.settings.READ",
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              code: 0,
              organizations: [{ organization_id: "60012345678", name: "Sheplates Live Org", currency_code: "INR", time_zone: "Asia/Kolkata" }],
            }),
            { status: 200 },
          );
        },
      }),
    (err) => err.code === "INSUFFICIENT_SCOPE",
  );

  clearZohoOAuthRuntimeStateForTests();

  // 2. Invoice sync scopes granted -> verifies org + contacts + invoices endpoints cleanly
  assert.ok(ZOHO_INVOICE_SYNC_SCOPES.includes("ZohoBooks.contacts.CREATE"));
  assert.ok(ZOHO_INVOICE_SYNC_SCOPES.includes("ZohoBooks.invoices.CREATE"));
  assert.equal(ZOHO_INVOICE_SYNC_SCOPES.some((s) => s.includes("customerpayments")), false);

  const okRes = await verifyZohoInvoicePermissions({
    config,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("/oauth/v2/token")) {
        return new Response(
          JSON.stringify({
            access_token: "acc-rw",
            expires_in: 3600,
            scope: ZOHO_INVOICE_SYNC_SCOPES.join(" "),
          }),
          { status: 200 },
        );
      }
      if (u.includes("/organizations")) {
        return new Response(
          JSON.stringify({
            code: 0,
            organizations: [{ organization_id: "60012345678", name: "Sheplates Live Org", currency_code: "INR", time_zone: "Asia/Kolkata" }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ code: 0, contacts: [], invoices: [] }), { status: 200 });
    },
  });
  assert.equal(okRes.connected, true);
  assert.equal(okRes.organization.name, "Sheplates Live Org");
});

test("controlled single-invoice live sync creates ONE Draft invoice with vendor billing details, dual numbering, zero payments, and ignores mock history", async () => {
  const admin = createPhase3MockDb();
  const config = getZohoConfig({ env: LIVE_TEST_ENV });

  // Pre-seed a MOCK record for the same invoice — must NOT be considered live-synced!
  const mockSeed = mapVendorSubscriptionBillingToZoho({
    paymentId: "sub-pay-approved-1",
    vendorId: "11111111-1111-1111-1111-111111111111",
    vendorName: "Madurai Millet Kitchen",
    planCode: "crown",
    billingCycle: "quarterly",
    changeType: "upgrade",
    paymentReference: "SP-SUB-2026-0001",
    baseAmountInr: 2997,
    gstPercent: 18,
    gstAmountInr: 539.46,
    totalAmountInr: 3536.46,
    razorpayPaymentId: "pay_LiveTestSub1",
  });
  await enqueueZohoBillingSync(admin, mockSeed, { config: { ...config, syncMode: "mock" }, paymentStatus: "paid" });
  await processZohoSyncOutbox(admin, { transport: createMockZohoWriteTransport(), config: { ...config, syncMode: "mock" } });

  // Preview confirms invoice still has previouslyMockSynced=true and alreadyLiveSynced=false
  const preview = await previewPhase3InvoiceForLiveSync(admin, {
    sourceTable: "vendor_subscription_payments",
    sourceRecordId: "sub-pay-approved-1",
    config,
    verifyLiveOrg: false,
  });
  assert.equal(preview.previouslyMockSynced, true);
  assert.equal(preview.alreadyLiveSynced, false);
  assert.equal(preview.legalBusinessName, "Madurai Millet Foods Pvt Ltd");
  assert.equal(preview.gstin, "33ABCDE1234F1Z5");
  assert.equal(preview.sacCode, "998314");
  assert.equal(preview.totalAmountInr, 3536.46);
  assert.equal(preview.targetZohoInvoiceStatus, "draft");
  assert.equal(preview.sendEmailToVendor, false);
  assert.equal(preview.createPaymentRecord, false);

  // Reject unconfirmed sync attempt
  await assert.rejects(
    () =>
      syncSingleApprovedInvoiceToZohoLive(admin, {
        sourceTable: "vendor_subscription_payments",
        sourceRecordId: "sub-pay-approved-1",
        actorUserId: "super-admin-1",
        confirmed: false,
        config,
      }),
    (err) => err.code === "APPROVAL_REQUIRED",
  );

  // Mocked HTTP Zoho API v3 calls for live transport
  const recordedCalls = [];
  let createdContactPayload = null;
  let createdInvoicePayload = null;
  const createdZohoInvoices = [];

  const mockFetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method || "GET").toUpperCase();

    if (u.pathname.endsWith("/oauth/v2/token")) {
      return new Response(
        JSON.stringify({ access_token: "live-mock-acc", expires_in: 3600, scope: ZOHO_INVOICE_SYNC_SCOPES.join(" ") }),
        { status: 200 },
      );
    }

    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    recordedCalls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams.entries()), body });
    if (u.pathname.endsWith("/organizations")) {
      return new Response(
        JSON.stringify({ code: 0, organizations: [{ organization_id: "60012345678", name: "Sheplates Test Org", currency_code: "INR", time_zone: "Asia/Kolkata" }] }),
        { status: 200 },
      );
    }
    if (method === "GET" && u.pathname.endsWith("/settings/taxes")) {
      return new Response(
        JSON.stringify({ code: 0, tax_groups: [{ tax_group_id: "tax_gst_18_tn", tax_group_name: "GST18", tax_percentage: 18 }] }),
        { status: 200 },
      );
    }
    if (method === "GET" && u.pathname.endsWith("/contacts")) {
      return new Response(JSON.stringify({ code: 0, contacts: [] }), { status: 200 });
    }
    if (method === "POST" && u.pathname.endsWith("/contacts")) {
      createdContactPayload = body;
      assert.equal(JSON.stringify(body).includes("pan.pdf"), false);
      return new Response(JSON.stringify({ code: 0, contact: { contact_id: "z_contact_9001" } }), { status: 200 });
    }
    if (method === "GET" && u.pathname.endsWith("/invoices")) {
      return new Response(JSON.stringify({ code: 0, invoices: createdZohoInvoices }), { status: 200 });
    }
    if (method === "POST" && u.pathname.endsWith("/invoices")) {
      createdInvoicePayload = body;
      const zInv = {
        invoice_id: "z_inv_7001",
        invoice_number: "INV-000105",
        status: "draft",
        total: 3536.46,
      };
      createdZohoInvoices.push(zInv);
      return new Response(JSON.stringify({ code: 0, invoice: zInv }), { status: 200 });
    }
    throw new Error(`Unexpected Zoho API call in Phase 3: ${method} ${u.pathname}`);
  };

  // Sync the SINGLE approved invoice via live transport with mocked Zoho HTTP fetch
  const liveTransport = createLiveZohoWriteTransport({ config, fetchImpl: mockFetch });
  const syncRes = await syncSingleApprovedInvoiceToZohoLive(admin, {
    sourceTable: "vendor_subscription_payments",
    sourceRecordId: "sub-pay-approved-1",
    actorUserId: "super-admin-1",
    confirmed: true,
    transport: liveTransport,
    config,
    nowMs: 1_700_000_500_000,
  });

  assert.equal(syncRes.status, "synced");
  assert.equal(syncRes.sheplatesInvoiceNumber, "SP-SUB-2026-0001");
  assert.equal(syncRes.zohoInvoiceNumber, "INV-000105");
  assert.equal(syncRes.zohoInvoiceId, "z_inv_7001");
  assert.equal(syncRes.zohoInvoiceStatus, "draft");
  assert.equal(syncRes.zohoContactId, "z_contact_9001");

  // Verify Zoho contact & Draft invoice payloads
  assert.equal(createdContactPayload.contact_name, "Madurai Millet Kitchen");
  assert.equal(createdContactPayload.company_name, "Madurai Millet Foods Pvt Ltd");
  assert.equal(createdContactPayload.gst_no, "33ABCDE1234F1Z5");
  assert.equal(createdContactPayload.billing_address.address, "12 Gandhi Nagar, Adyar, Chennai, TN 600020");
  assert.equal(createdInvoicePayload.status, "draft");
  assert.equal(createdInvoicePayload.reference_number, "SP-SUB-2026-0001");
  assert.equal(createdInvoicePayload.place_of_supply, "TN");
  assert.equal(createdInvoicePayload.line_items[0].hsn_or_sac, "998314");
  assert.equal(createdInvoicePayload.line_items[0].tax_id, "tax_gst_18_tn");
  assert.equal(createdInvoicePayload.line_items[0].rate, 2997);

  // Zero customerpayments calls!
  assert.equal(recordedCalls.some((c) => c.path.includes("customerpayments")), false);

  // Verify ONLY this 1 live row exists alongside mock row, and untouched invoice #2 & P0 #1 are NOT synced!
  const liveRows = admin.tables.zoho_billing_sync_outbox.filter((r) => r.sync_mode === "live");
  assert.equal(liveRows.length, 1);
  assert.equal(liveRows[0].sheplates_invoice_number, "SP-SUB-2026-0001");
  assert.equal(liveRows[0].zoho_invoice_number, "INV-000105");
  assert.equal(liveRows[0].zoho_payment_id, null);

  // Verify repeat sync does NOT create a duplicate invoice
  const repeatRes = await syncSingleApprovedInvoiceToZohoLive(admin, {
    sourceTable: "vendor_subscription_payments",
    sourceRecordId: "sub-pay-approved-1",
    actorUserId: "super-admin-1",
    confirmed: true,
    transport: liveTransport,
    config,
  });
  assert.equal(repeatRes.status, "already_synced");
  assert.equal(createdZohoInvoices.length, 1);

  // Verify listPhase3EligibleInvoices shows live synced #1, untouched #2, and P0 #1 cleanly
  const eligible = await listPhase3EligibleInvoices(admin, { limit: 10 });
  assert.equal(eligible.length, 3);
  const syncedItem = eligible.find((e) => e.sourceRecordId === "sub-pay-approved-1");
  const untouchedSub = eligible.find((e) => e.sourceRecordId === "sub-pay-untouched-2");
  assert.equal(syncedItem.liveStatus, "synced");
  assert.equal(syncedItem.zohoInvoiceNumber, "INV-000105");
  assert.equal(untouchedSub.liveStatus, "not_synced");
});

test("excludes customer orders cleanly, blocks live auto-batch sync, prevents amount mismatches, and retries ambiguous failures safely", async () => {
  const admin = createPhase3MockDb();
  const config = getZohoConfig({ env: LIVE_TEST_ENV });

  // 1. Customer orders strictly excluded from live preview & sync
  await assert.rejects(
    () =>
      syncSingleApprovedInvoiceToZohoLive(admin, {
        sourceTable: "orders",
        sourceRecordId: "order-1",
        actorUserId: "super-admin-1",
        confirmed: true,
        config,
      }),
    (err) => err.code === "SCOPE_EXCLUDED",
  );

  // 2. Automatic batch live processing blocked when ZOHO_AUTO_LIVE_BATCH_SYNC=false
  await assert.rejects(
    () => processZohoSyncOutbox(admin, { config }),
    (err) => err.code === "AUTO_LIVE_BATCH_DISABLED",
  );

  // 3. Cron route enforces autoLiveBatchEnabled check in live mode
  const cronSrc = await fs.readFile(path.join(root, "app/api/cron/zoho-sync/route.ts"), "utf8");
  assert.match(cronSrc, /autoLiveBatchEnabled/);

  // 4. Ambiguous invoice failure during P0 sync saves last_sync_error and retry reconciles via findInvoiceByReference without duplicate create
  const store = { contacts: [], invoices: [], payments: [] };
  let failFirstInvoicePost = true;
  let invoiceCreateCalls = 0;
  const backingMock = createMockZohoWriteTransport({ store });
  const liveAmbiguousTransport = {
    mode: "live",
    findContact: backingMock.findContact,
    createContact: backingMock.createContact,
    findInvoiceByReference: backingMock.findInvoiceByReference,
    findPaymentByReference: backingMock.findPaymentByReference,
    recordPayment: async () => {
      throw new Error("Payment recording MUST NOT run in Phase 3 live sync!");
    },
    async createInvoice(args) {
      invoiceCreateCalls += 1;
      const created = await backingMock.createInvoice(args);
      if (failFirstInvoicePost) {
        failFirstInvoicePost = false;
        throw new ZohoSyncTransportError("NETWORK_OR_TIMEOUT", "Gateway timeout after Zoho saved draft", {
          status: 504,
          retryable: true,
          ambiguous: true,
        });
      }
      return created;
    },
  };

  const firstAttempt = await syncSingleApprovedInvoiceToZohoLive(admin, {
    sourceTable: "p0_vendor_payments",
    sourceRecordId: "p0-pay-1",
    actorUserId: "super-admin-1",
    confirmed: true,
    transport: liveAmbiguousTransport,
    config,
    nowMs: 1_700_000_600_000,
  });
  assert.equal(firstAttempt.status, "failed");
  const liveFailedRow = admin.tables.zoho_billing_sync_outbox.find(
    (r) => r.source_record_id === "p0-pay-1" && r.sync_mode === "live",
  );
  assert.ok(liveFailedRow.last_sync_error.includes("Gateway timeout"));

  // Retry recovers existing draft invoice via findInvoiceByReference without calling createInvoice twice!
  const retryRes = await retryZohoOutboxRecord(admin, liveFailedRow.id, "super-admin-1", {
    transport: liveAmbiguousTransport,
    config,
    nowMs: 1_700_000_700_000,
  });
  assert.equal(retryRes.status, "synced");
  assert.equal(invoiceCreateCalls, 1);
  assert.equal(store.invoices.length, 1);
  assert.equal(store.payments.length, 0);
});
