/**
 * Phase 2 Zoho Books Billing Sync Engine:
 * - Supports Mocked Zoho API Transport (default in localhost/testing) and future guarded Live HTTP v3 Transport.
 * - Transactional outbox enqueueing + idempotency + ambiguous response reconciliation + exponential backoff + rate-limit handling.
 * - Strictly refuses syncing failed, pending, cancelled, or zero-amount prepaid child deliveries.
 * - Never auto-emails invoices; never fails or reverses a confirmed Sheplates payment.
 */

import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getZohoConfig, sanitizeZohoError, type ZohoConfig, type ZohoEnvMap } from "./zoho-config.ts";
import { getRuntimeZohoRefreshToken, getZohoAccessToken } from "./zoho-oauth.ts";
import {
  mapCustomerOrderBillingToZoho,
  mapP0ActivationBillingToZoho,
  mapVendorSubscriptionBillingToZoho,
  type ZohoMappedBillingRecord,
  type ZohoMappedContact,
} from "./zoho-billing-mapper.ts";
import { getOrCreateInvoice } from "./invoice-server.ts";
import { normalizeGstMode } from "./billing.ts";

export class ZohoSyncTransportError extends Error {
  code: string;
  status: number;
  retryable: boolean;
  ambiguous: boolean;
  retryAfterSeconds?: number;

  constructor(
    code: string,
    message: string,
    options?: { status?: number; retryable?: boolean; ambiguous?: boolean; retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = "ZohoSyncTransportError";
    this.code = code;
    this.status = options?.status ?? 500;
    this.retryable = options?.retryable ?? true;
    this.ambiguous = options?.ambiguous ?? false;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export interface ZohoWriteTransport {
  readonly mode: "mock" | "live";
  findContact(input: { organizationId: string; email?: string; contactName: string }): Promise<{ contactId: string } | null>;
  createContact(input: { organizationId: string; contact: ZohoMappedContact }): Promise<{ contactId: string }>;
  findInvoiceByReference(input: { organizationId: string; referenceNumber: string }): Promise<{ invoiceId: string; status: string } | null>;
  createInvoice(input: { organizationId: string; contactId: string; record: ZohoMappedBillingRecord }): Promise<{ invoiceId: string; invoiceNumber: string }>;
  findPaymentByReference(input: { organizationId: string; referenceNumber: string }): Promise<{ paymentId: string } | null>;
  recordPayment(input: { organizationId: string; contactId: string; invoiceId: string; record: ZohoMappedBillingRecord }): Promise<{ paymentId: string }>;
}

export function computeRetryBackoffMs(retryCount: number, retryAfterSeconds?: number): number {
  if (retryAfterSeconds && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return Math.min(3600_000, Math.max(5_000, Math.round(retryAfterSeconds * 1000)));
  }
  const exp = Math.min(6, Math.max(0, retryCount - 1));
  return Math.min(3600_000, 60_000 * Math.pow(2, exp));
}

export type MockZohoStore = {
  contacts: Array<{ contactId: string; organizationId: string; contactName: string; contactEmail?: string }>;
  invoices: Array<{ invoiceId: string; organizationId: string; referenceNumber: string; contactId: string; total: number; sentEmail: boolean }>;
  payments: Array<{ paymentId: string; organizationId: string; referenceNumber: string; invoiceId: string; contactId: string; amount: number }>;
};

export function createMockZohoWriteTransport(options?: {
  store?: MockZohoStore;
  beforeCall?: (op: "findContact" | "createContact" | "findInvoice" | "createInvoice" | "findPayment" | "recordPayment") => Promise<void> | void;
}): ZohoWriteTransport {
  const store: MockZohoStore = options?.store ?? { contacts: [], invoices: [], payments: [] };
  const idFor = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;

  return {
    mode: "mock",
    async findContact({ organizationId, email, contactName }) {
      await options?.beforeCall?.("findContact");
      const hit = store.contacts.find(
        (c) =>
          c.organizationId === organizationId &&
          ((email && c.contactEmail && c.contactEmail.toLowerCase() === email.toLowerCase()) ||
            c.contactName.toLowerCase() === contactName.toLowerCase()),
      );
      return hit ? { contactId: hit.contactId } : null;
    },
    async createContact({ organizationId, contact }) {
      await options?.beforeCall?.("createContact");
      const existing = await this.findContact({
        organizationId,
        email: contact.contactEmail,
        contactName: contact.contactName,
      });
      if (existing) return existing;
      const contactId = idFor("mock_zc");
      store.contacts.push({
        contactId,
        organizationId,
        contactName: contact.contactName,
        contactEmail: contact.contactEmail,
      });
      return { contactId };
    },
    async findInvoiceByReference({ organizationId, referenceNumber }) {
      await options?.beforeCall?.("findInvoice");
      const hit = store.invoices.find(
        (inv) => inv.organizationId === organizationId && inv.referenceNumber === referenceNumber,
      );
      return hit ? { invoiceId: hit.invoiceId, status: "sent" } : null;
    },
    async createInvoice({ organizationId, contactId, record }) {
      await options?.beforeCall?.("createInvoice");
      const existing = store.invoices.find(
        (inv) => inv.organizationId === organizationId && inv.referenceNumber === record.sheplatesInvoiceNumber,
      );
      if (existing) return { invoiceId: existing.invoiceId, invoiceNumber: record.sheplatesInvoiceNumber };
      const invoiceId = idFor("mock_zinv");
      store.invoices.push({
        invoiceId,
        organizationId,
        referenceNumber: record.sheplatesInvoiceNumber,
        contactId,
        total: record.grossAmountInr,
        sentEmail: false,
      });
      return { invoiceId, invoiceNumber: record.sheplatesInvoiceNumber };
    },
    async findPaymentByReference({ organizationId, referenceNumber }) {
      await options?.beforeCall?.("findPayment");
      const hit = store.payments.find(
        (p) => p.organizationId === organizationId && p.referenceNumber === referenceNumber,
      );
      return hit ? { paymentId: hit.paymentId } : null;
    },
    async recordPayment({ organizationId, contactId, invoiceId, record }) {
      await options?.beforeCall?.("recordPayment");
      const existing = store.payments.find(
        (p) => p.organizationId === organizationId && p.referenceNumber === record.razorpayPaymentId,
      );
      if (existing) return { paymentId: existing.paymentId };
      const paymentId = idFor("mock_zpay");
      store.payments.push({
        paymentId,
        organizationId,
        referenceNumber: record.razorpayPaymentId,
        invoiceId,
        contactId,
        amount: record.grossAmountInr,
      });
      return { paymentId };
    },
  };
}

/**
 * Live Zoho Books HTTP v3 write adapter. Guarded so it is NEVER invoked unless
 * ZOHO_SYNC_ENABLED === "true" and ZOHO_SYNC_MODE === "live".
 */
export function createLiveZohoWriteTransport(options: {
  config: ZohoConfig;
  fetchImpl?: typeof fetch;
}): ZohoWriteTransport {
  const { config } = options;
  const fetchFn = options.fetchImpl ?? fetch;

  async function requestZoho(
    method: "GET" | "POST",
    path: string,
    query: Record<string, string>,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    if (!config.syncEnabled || config.syncMode !== "live") {
      throw new ZohoSyncTransportError(
        "SYNC_DISABLED",
        "Live Zoho write blocked: ZOHO_SYNC_ENABLED=true and ZOHO_SYNC_MODE=live are required.",
        { status: 403, retryable: false, ambiguous: false },
      );
    }
    const tokenInfo = await getZohoAccessToken({ config, fetchImpl: fetchFn });
    const url = new URL(`${config.apiBaseUrl}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);

    let resp: Response;
    try {
      resp = await fetchFn(url.toString(), {
        method,
        headers: {
          Authorization: `Zoho-oauthtoken ${tokenInfo.accessToken}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(12_000),
      });
    } catch (err) {
      throw new ZohoSyncTransportError(
        "NETWORK_OR_TIMEOUT",
        sanitizeZohoError(err, [config.clientSecret, config.refreshToken, tokenInfo.accessToken]),
        { status: 504, retryable: true, ambiguous: method === "POST" },
      );
    }

    if (resp.status === 429) {
      const retryAfter = Number(resp.headers.get("retry-after") || "60");
      throw new ZohoSyncTransportError("RATE_LIMITED", "Zoho Books API rate limit reached.", {
        status: 429,
        retryable: true,
        ambiguous: false,
        retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : 60,
      });
    }

    const payload = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    const zohoCode = Number(payload.code ?? 0);
    if (!resp.ok || (payload.code !== undefined && zohoCode !== 0)) {
      const msg = sanitizeZohoError(payload.message || `Zoho HTTP ${resp.status}`, [
        config.clientSecret,
        config.refreshToken,
        tokenInfo.accessToken,
      ]);
      const retryable = resp.status >= 500 || resp.status === 408 || resp.status === 429;
      throw new ZohoSyncTransportError(
        resp.status === 403 || zohoCode === 57 ? "INSUFFICIENT_SCOPE" : `ZOHO_${resp.status}`,
        msg,
        { status: resp.status, retryable, ambiguous: method === "POST" && resp.status >= 500 },
      );
    }
    return payload;
  }

  return {
    mode: "live",
    async findContact({ organizationId, email, contactName }) {
      const data = await requestZoho("GET", "/contacts", {
        organization_id: organizationId,
        ...(email ? { email } : { contact_name: contactName }),
      });
      const contacts = (data.contacts as Array<{ contact_id?: string }> | undefined) || [];
      return contacts[0]?.contact_id ? { contactId: String(contacts[0].contact_id) } : null;
    },
    async createContact({ organizationId, contact }) {
      const data = await requestZoho(
        "POST",
        "/contacts",
        { organization_id: organizationId },
        {
          contact_name: contact.contactName,
          company_name: contact.companyName || contact.contactName,
          contact_type: "customer",
          gst_treatment: contact.gstTreatment,
          ...(contact.gstin ? { gst_no: contact.gstin } : {}),
          ...(contact.contactEmail
            ? {
                contact_persons: [
                  {
                    email: contact.contactEmail,
                    phone: contact.contactPhone || undefined,
                    is_primary_contact: true,
                  },
                ],
              }
            : {}),
        },
      );
      const created = data.contact as { contact_id?: string } | undefined;
      if (!created?.contact_id) throw new ZohoSyncTransportError("MALFORMED_RESPONSE", "Missing Zoho contact_id.");
      return { contactId: String(created.contact_id) };
    },
    async findInvoiceByReference({ organizationId, referenceNumber }) {
      const data = await requestZoho("GET", "/invoices", {
        organization_id: organizationId,
        reference_number: referenceNumber,
      });
      const invoices = (data.invoices as Array<{ invoice_id?: string; status?: string }> | undefined) || [];
      return invoices[0]?.invoice_id
        ? { invoiceId: String(invoices[0].invoice_id), status: String(invoices[0].status || "draft") }
        : null;
    },
    async createInvoice({ organizationId, contactId, record }) {
      // Never auto-send email: `send=false`
      const data = await requestZoho(
        "POST",
        "/invoices",
        { organization_id: organizationId, send: "false" },
        {
          customer_id: contactId,
          reference_number: record.sheplatesInvoiceNumber,
          date: record.paymentDate,
          currency_code: record.currency,
          line_items: record.lineItems.map((li) => ({
            name: li.name,
            description: li.description,
            hsn_or_sac: li.hsn_or_sac,
            quantity: li.quantity,
            rate: li.rate,
          })),
          notes: record.notes.join("\n"),
          custom_fields: [],
        },
      );
      const inv = data.invoice as { invoice_id?: string; invoice_number?: string } | undefined;
      if (!inv?.invoice_id) throw new ZohoSyncTransportError("MALFORMED_RESPONSE", "Missing Zoho invoice_id.");
      return { invoiceId: String(inv.invoice_id), invoiceNumber: String(inv.invoice_number || record.sheplatesInvoiceNumber) };
    },
    async findPaymentByReference({ organizationId, referenceNumber }) {
      const data = await requestZoho("GET", "/customerpayments", {
        organization_id: organizationId,
        reference_number: referenceNumber,
      });
      const payments = (data.customerpayments as Array<{ payment_id?: string }> | undefined) || [];
      return payments[0]?.payment_id ? { paymentId: String(payments[0].payment_id) } : null;
    },
    async recordPayment({ organizationId, contactId, invoiceId, record }) {
      const data = await requestZoho(
        "POST",
        "/customerpayments",
        { organization_id: organizationId },
        {
          customer_id: contactId,
          payment_mode: "Razorpay",
          amount: record.grossAmountInr,
          date: record.paymentDate,
          reference_number: record.razorpayPaymentId,
          description: `Sheplates ${record.transactionType} · ${record.sheplatesInvoiceNumber}`,
          invoices: [{ invoice_id: invoiceId, amount_applied: record.grossAmountInr }],
        },
      );
      const payment = data.payment as { payment_id?: string } | undefined;
      if (!payment?.payment_id) throw new ZohoSyncTransportError("MALFORMED_RESPONSE", "Missing Zoho payment_id.");
      return { paymentId: String(payment.payment_id) };
    },
  };
}

export async function enqueueZohoBillingSync(
  admin: SupabaseClient,
  record: ZohoMappedBillingRecord,
  options?: {
    env?: ZohoEnvMap;
    config?: ZohoConfig;
    paymentStatus?: string;
  },
): Promise<{ queued: boolean; deduped?: boolean; syncStatus?: string; reason?: string }> {
  if (options?.paymentStatus && options.paymentStatus !== "paid") {
    return { queued: false, reason: "Only verified paid transactions can enter Zoho billing sync." };
  }
  if (!record.razorpayPaymentId || record.grossAmountInr <= 0) {
    return { queued: false, reason: "Non-payable or zero-amount record skipped." };
  }

  const config =
    options?.config ??
    getZohoConfig({
      env: options?.env,
      runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    });

  const syncStatus: "pending" | "awaiting_approval" | "disabled" =
    record.transactionType === "customer_refund" || record.transactionType === "vendor_settlement"
      ? config.syncRefundsAndPayouts
        ? "pending"
        : "disabled"
      : record.approvalRequired
        ? "awaiting_approval"
        : "pending";

  const orgId = config.organizationId || "UNCONFIGURED";
  const nowIso = new Date().toISOString();

  const res = await admin.from("zoho_billing_sync_outbox").insert({
    idempotency_key: record.idempotencyKey,
    source_table: record.sourceTable,
    source_record_id: record.sourceRecordId,
    source_order_id: record.sourceOrderId || null,
    transaction_type: record.transactionType,
    sheplates_invoice_number: record.sheplatesInvoiceNumber,
    sheplates_invoice_kind: record.sheplatesInvoiceKind,
    razorpay_payment_id: record.razorpayPaymentId,
    razorpay_order_id: record.razorpayOrderId || null,
    sheplates_entity_type: record.contact.entityType,
    sheplates_entity_id: record.contact.entityId,
    zoho_organization_id: orgId,
    currency: record.currency,
    gross_amount_inr: record.grossAmountInr,
    platform_revenue_inr: record.platformRevenueInr,
    vendor_payable_inr: record.vendorPayableInr,
    tax_amount_inr: record.taxAmountInr,
    gst_mode: record.gstMode,
    sac_hsn_code: record.sacHsnCode,
    payload_snapshot: record,
    sync_status: syncStatus,
    sync_mode: config.syncMode,
    ambiguous_reference: record.sheplatesInvoiceNumber,
    created_at: nowIso,
    updated_at: nowIso,
  });

  if (res.error) {
    if (res.error.code === "23505") {
      return { queued: false, deduped: true, syncStatus };
    }
    throw res.error;
  }
  return { queued: true, deduped: false, syncStatus };
}

export async function syncZohoOutboxRecord(
  admin: SupabaseClient,
  outboxRow: Record<string, unknown>,
  options: {
    transport: ZohoWriteTransport;
    config: ZohoConfig;
    nowMs?: number;
  },
): Promise<{ status: "synced" | "failed" | "skipped"; zohoContactId?: string; zohoInvoiceId?: string; zohoPaymentId?: string; error?: string }> {
  const rowStatus = String(outboxRow.sync_status || "");
  if (rowStatus === "synced") {
    return {
      status: "skipped",
      zohoContactId: outboxRow.zoho_contact_id ? String(outboxRow.zoho_contact_id) : undefined,
      zohoInvoiceId: outboxRow.zoho_invoice_id ? String(outboxRow.zoho_invoice_id) : undefined,
      zohoPaymentId: outboxRow.zoho_payment_id ? String(outboxRow.zoho_payment_id) : undefined,
    };
  }
  if (rowStatus === "awaiting_approval" || rowStatus === "disabled") {
    return { status: "skipped" };
  }

  const record = outboxRow.payload_snapshot as ZohoMappedBillingRecord;
  const orgId = options.config.organizationId || String(outboxRow.zoho_organization_id || "");
  if (!orgId || orgId === "UNCONFIGURED") {
    throw new ZohoSyncTransportError("MISSING_ORG", "ZOHO_ORGANIZATION_ID is missing.", { retryable: false });
  }

  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rowId = String(outboxRow.id);
  const { transport } = options;

  try {
    // 1. Contact resolution (check local zoho_contact_mappings -> find in Zoho -> create)
    let contactId = outboxRow.zoho_contact_id ? String(outboxRow.zoho_contact_id) : "";
    if (!contactId) {
      const cached = await admin
        .from("zoho_contact_mappings")
        .select("zoho_contact_id")
        .eq("zoho_organization_id", orgId)
        .eq("sheplates_entity_type", record.contact.entityType)
        .eq("sheplates_entity_id", record.contact.entityId)
        .eq("sync_mode", transport.mode)
        .maybeSingle();
      if (cached.data?.zoho_contact_id) {
        contactId = String(cached.data.zoho_contact_id);
      }
    }
    if (!contactId) {
      const found = await transport.findContact({
        organizationId: orgId,
        email: record.contact.contactEmail,
        contactName: record.contact.contactName,
      });
      if (found) {
        contactId = found.contactId;
      } else {
        const created = await transport.createContact({ organizationId: orgId, contact: record.contact });
        contactId = created.contactId;
      }
      await admin
        .from("zoho_contact_mappings")
        .upsert(
          {
            sheplates_entity_type: record.contact.entityType,
            sheplates_entity_id: record.contact.entityId,
            contact_name: record.contact.contactName,
            contact_email: record.contact.contactEmail || null,
            gst_treatment: record.contact.gstTreatment,
            gstin: record.contact.gstin || null,
            zoho_organization_id: orgId,
            zoho_contact_id: contactId,
            sync_mode: transport.mode,
            updated_at: nowIso,
          },
          { onConflict: "zoho_organization_id,sheplates_entity_type,sheplates_entity_id,sync_mode" },
        )
        .then(() => null, () => null);
    }

    // 2. Invoice find-or-create with ambiguous response reconciliation BEFORE creating
    let invoiceId = outboxRow.zoho_invoice_id ? String(outboxRow.zoho_invoice_id) : "";
    if (!invoiceId) {
      const existingInv = await transport.findInvoiceByReference({
        organizationId: orgId,
        referenceNumber: record.sheplatesInvoiceNumber,
      });
      if (existingInv) {
        invoiceId = existingInv.invoiceId;
      } else {
        const createdInv = await transport.createInvoice({ organizationId: orgId, contactId, record });
        invoiceId = createdInv.invoiceId;
      }
    }

    // 3. Payment find-or-create (reconciled by razorpayPaymentId before creation)
    let paymentId = outboxRow.zoho_payment_id ? String(outboxRow.zoho_payment_id) : "";
    if (!paymentId) {
      const existingPay = await transport.findPaymentByReference({
        organizationId: orgId,
        referenceNumber: record.razorpayPaymentId,
      });
      if (existingPay) {
        paymentId = existingPay.paymentId;
      } else {
        const createdPay = await transport.recordPayment({
          organizationId: orgId,
          contactId,
          invoiceId,
          record,
        });
        paymentId = createdPay.paymentId;
      }
    }

    await admin
      .from("zoho_billing_sync_outbox")
      .update({
        zoho_contact_id: contactId,
        zoho_invoice_id: invoiceId,
        zoho_payment_id: paymentId,
        sync_status: "synced",
        sync_mode: transport.mode,
        last_error: null,
        last_error_code: null,
        synced_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", rowId);

    return { status: "synced", zohoContactId: contactId, zohoInvoiceId: invoiceId, zohoPaymentId: paymentId };
  } catch (err) {
    const nextRetryCount = Number(outboxRow.retry_count || 0) + 1;
    const tErr =
      err instanceof ZohoSyncTransportError
        ? err
        : new ZohoSyncTransportError(
            "ZOHO_SYNC_ERROR",
            sanitizeZohoError(err, [options.config.clientSecret, options.config.refreshToken]),
          );
    const delayMs = computeRetryBackoffMs(nextRetryCount, tErr.retryAfterSeconds);
    const nextRetryAt = new Date(nowMs + delayMs).toISOString();

    await admin
      .from("zoho_billing_sync_outbox")
      .update({
        sync_status: "failed",
        retry_count: nextRetryCount,
        next_retry_at: nextRetryAt,
        last_error: sanitizeZohoError(tErr.message, [options.config.clientSecret, options.config.refreshToken]),
        last_error_code: tErr.code,
        updated_at: nowIso,
      })
      .eq("id", rowId);

    return { status: "failed", error: tErr.message };
  }
}

export async function processZohoSyncOutbox(
  admin: SupabaseClient,
  options?: {
    transport?: ZohoWriteTransport;
    config?: ZohoConfig;
    env?: ZohoEnvMap;
    limit?: number;
    nowMs?: number;
  },
): Promise<{ processed: number; synced: number; failed: number; skipped: number; mode: "mock" | "live" }> {
  const config =
    options?.config ??
    getZohoConfig({
      env: options?.env,
      runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    });
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const transport =
    options?.transport ??
    (config.syncEnabled && config.syncMode === "live"
      ? createLiveZohoWriteTransport({ config })
      : createMockZohoWriteTransport());

  const { data: rows, error } = await admin
    .from("zoho_billing_sync_outbox")
    .select("*")
    .in("sync_status", ["pending", "failed"])
    .lte("next_retry_at", nowIso)
    .order("created_at", { ascending: true })
    .limit(options?.limit ?? 25);

  if (error) throw error;
  let synced = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of rows || []) {
    const retryCount = Number(row.retry_count || 0);
    const maxRetries = Number(row.max_retries || 5);
    if (row.sync_status === "failed" && retryCount >= maxRetries) {
      skipped += 1;
      continue;
    }
    const res = await syncZohoOutboxRecord(admin, row, { transport, config, nowMs });
    if (res.status === "synced") synced += 1;
    else if (res.status === "failed") failed += 1;
    else skipped += 1;
  }

  return {
    processed: (rows || []).length,
    synced,
    failed,
    skipped,
    mode: transport.mode,
  };
}

export async function retryZohoOutboxRecord(
  admin: SupabaseClient,
  recordId: string,
  actorUserId: string,
  options?: {
    transport?: ZohoWriteTransport;
    config?: ZohoConfig;
    nowMs?: number;
  },
): Promise<{ status: "synced" | "failed" | "skipped"; error?: string; zohoInvoiceId?: string; zohoPaymentId?: string }> {
  const { data: row, error } = await admin
    .from("zoho_billing_sync_outbox")
    .select("*")
    .eq("id", recordId)
    .maybeSingle();
  if (error || !row) {
    throw new ZohoSyncTransportError("NOT_FOUND", "Outbox record not found.", { status: 404, retryable: false });
  }
  if (row.sync_status === "awaiting_approval" || row.sync_status === "disabled") {
    throw new ZohoSyncTransportError(
      "APPROVAL_REQUIRED",
      "This transaction category requires Founder/CA approval before syncing.",
      { status: 409, retryable: false },
    );
  }
  if (row.sync_status === "synced") {
    return {
      status: "skipped",
      zohoInvoiceId: row.zoho_invoice_id ? String(row.zoho_invoice_id) : undefined,
      zohoPaymentId: row.zoho_payment_id ? String(row.zoho_payment_id) : undefined,
    };
  }

  const config =
    options?.config ??
    getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });
  const transport =
    options?.transport ??
    (config.syncEnabled && config.syncMode === "live"
      ? createLiveZohoWriteTransport({ config })
      : createMockZohoWriteTransport());

  await admin
    .from("zoho_billing_sync_outbox")
    .update({ last_retried_by: actorUserId, sync_status: "pending", next_retry_at: new Date().toISOString() })
    .eq("id", recordId);

  const retryResult = await syncZohoOutboxRecord(
    admin,
    { ...row, sync_status: "pending" },
    { transport, config, nowMs: options?.nowMs },
  );

  await admin
    .from("audit_logs")
    .insert({
      actor_id: actorUserId,
      action: "zoho_sync_manual_retry",
      entity_type: "zoho_billing_sync_outbox",
      entity_id: recordId,
      after_data: {
        status: retryResult.status,
        zohoInvoiceId: retryResult.zohoInvoiceId || null,
        zohoPaymentId: retryResult.zohoPaymentId || null,
      },
    })
    .then(() => null, () => null);

  return retryResult;
}

// ----------------------------------------------------------------------------------------------------------------
// Non-blocking backend enqueue hooks triggered only by verified Razorpay payment confirmations
// ----------------------------------------------------------------------------------------------------------------

export async function enqueueVerifiedSubscriptionBillingSync(
  admin: SupabaseClient,
  paymentRow: Record<string, unknown>,
): Promise<void> {
  try {
    if (String(paymentRow.status || "") !== "paid" || !paymentRow.razorpay_payment_id) return;
    const config = getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });
    if (!config.syncVendorSubscriptions) return;

    const vendorId = String(paymentRow.vendor_id || "");
    if (!vendorId) return;

    const [{ data: vendor }, { data: businessDoc }] = await Promise.all([
      admin.from("vendors").select("id,name,phone,owner_id").eq("id", vendorId).maybeSingle(),
      admin
        .from("vendor_documents")
        .select("document_number")
        .eq("vendor_id", vendorId)
        .eq("document_type", "business_details")
        .maybeSingle(),
    ]);

    let ownerEmail = "";
    if (vendor?.owner_id) {
      const u = await admin.auth.admin.getUserById(String(vendor.owner_id)).catch(() => null);
      ownerEmail = u?.data?.user?.email || "";
    }

    const mapped = mapVendorSubscriptionBillingToZoho({
      paymentId: String(paymentRow.id),
      vendorId,
      vendorName: String(vendor?.name || "Vendor"),
      vendorEmail: ownerEmail || null,
      vendorPhone: vendor?.phone ? String(vendor.phone) : null,
      vendorGstin: businessDoc?.document_number ? String(businessDoc.document_number) : null,
      planCode: String(paymentRow.plan_code || "crave"),
      billingCycle: paymentRow.billing_cycle ? String(paymentRow.billing_cycle) : "monthly",
      changeType: paymentRow.change_type ? String(paymentRow.change_type) : "onboarding",
      baseAmountInr: Number(paymentRow.base_amount_inr || 0),
      gstPercent: Number(paymentRow.gst_percent || 18),
      gstAmountInr: Number(paymentRow.gst_amount_inr || 0),
      totalAmountInr: Number(paymentRow.total_amount_inr || 0),
      razorpayPaymentId: String(paymentRow.razorpay_payment_id),
      razorpayOrderId: paymentRow.razorpay_order_id ? String(paymentRow.razorpay_order_id) : null,
      paymentReference: paymentRow.payment_reference ? String(paymentRow.payment_reference) : null,
      periodStart: paymentRow.period_start ? String(paymentRow.period_start) : null,
      periodEnd: paymentRow.period_end ? String(paymentRow.period_end) : null,
      paidAt: paymentRow.paid_at ? String(paymentRow.paid_at) : null,
    });

    await enqueueZohoBillingSync(admin, mapped, { config, paymentStatus: "paid" });
  } catch {
    // Non-blocking: a Zoho queue failure must never roll back a confirmed Razorpay subscription payment
  }
}

export async function enqueueVerifiedP0BillingSync(
  admin: SupabaseClient,
  p0PaymentRow: Record<string, unknown>,
): Promise<void> {
  try {
    if (String(p0PaymentRow.status || "") !== "paid" || !p0PaymentRow.razorpay_payment_id) return;
    const config = getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });
    if (!config.syncP0Activation) return;

    const vendorId = String(p0PaymentRow.vendor_id || "");
    const { data: vendor } = await admin
      .from("vendors")
      .select("id,name,p0_business_email,p0_contact_phone")
      .eq("id", vendorId)
      .maybeSingle();

    const mapped = mapP0ActivationBillingToZoho({
      paymentId: String(p0PaymentRow.id),
      vendorId,
      vendorName: String(vendor?.name || "Taster Vendor"),
      businessEmail: String(p0PaymentRow.sent_to_email || vendor?.p0_business_email || ""),
      contactPhone: vendor?.p0_contact_phone ? String(vendor.p0_contact_phone) : null,
      planCode: String(p0PaymentRow.plan_code || "taster"),
      paymentReference: String(p0PaymentRow.payment_reference || p0PaymentRow.id),
      baseAmountInr: Number(p0PaymentRow.base_amount_inr || 0),
      gstPercent: Number(p0PaymentRow.gst_percent || 18),
      gstAmountInr: Number(p0PaymentRow.gst_amount_inr || 0),
      totalAmountInr: Number(p0PaymentRow.total_amount_inr || 0),
      razorpayPaymentId: String(p0PaymentRow.razorpay_payment_id),
      razorpayOrderId: p0PaymentRow.razorpay_order_id ? String(p0PaymentRow.razorpay_order_id) : null,
      paidAt: p0PaymentRow.paid_at ? String(p0PaymentRow.paid_at) : null,
    });

    await enqueueZohoBillingSync(admin, mapped, { config, paymentStatus: "paid" });
  } catch {
    // Non-blocking: never break P0 payment confirmation
  }
}

export async function enqueueVerifiedOrderBillingSync(
  admin: SupabaseClient,
  orderId: string,
  razorpayPaymentId: string,
): Promise<void> {
  try {
    if (!orderId || !razorpayPaymentId) return;
    const config = getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });

    const [{ data: order }, { data: items }, invoiceRes] = await Promise.all([
      admin
        .from("orders")
        .select(
          "id,order_number,customer_id,vendor_id,schedule_id,food_drop_id,subtotal,vendor_base_total,markup_total,gst_rate,gst_amount,tax_amount,delivery_fee,discount_amount,total_amount,customer_total,gst_mode,commission_percent,commission_amount,vendor_payout,created_at",
        )
        .eq("id", orderId)
        .maybeSingle(),
      admin
        .from("order_items")
        .select("product_name,quantity,customer_price")
        .eq("order_id", orderId),
      getOrCreateInvoice(admin, orderId).catch(() => null),
    ]);

    if (!order) return;
    const [{ data: vendor }, { data: profile }, customerAuth] = await Promise.all([
      admin.from("vendors").select("id,name,category,gst_mode").eq("id", String(order.vendor_id)).maybeSingle(),
      admin.from("profiles").select("id,full_name").eq("id", String(order.customer_id)).maybeSingle(),
      admin.auth.admin.getUserById(String(order.customer_id)).catch(() => null),
    ]);

    const gstMode = normalizeGstMode(order.gst_mode ?? vendor?.gst_mode, vendor?.category || undefined);
    const sheplatesInvoiceNo =
      invoiceRes && "invoice" in invoiceRes ? invoiceRes.invoice.invoiceNo : String(order.order_number);

    const mapped = mapCustomerOrderBillingToZoho({
      orderId: String(order.id),
      orderNumber: String(order.order_number),
      sheplatesInvoiceNumber: sheplatesInvoiceNo,
      customerId: String(order.customer_id),
      customerName: profile?.full_name ? String(profile.full_name) : null,
      customerEmail: customerAuth?.data?.user?.email || null,
      vendorId: String(order.vendor_id),
      vendorName: vendor?.name ? String(vendor.name) : null,
      vendorCategory: vendor?.category ? String(vendor.category) : null,
      scheduleId: order.schedule_id ? String(order.schedule_id) : null,
      foodDropId: order.food_drop_id ? String(order.food_drop_id) : null,
      gstMode,
      gstRatePercent: Number(order.gst_rate || 0),
      subtotalInr: Number(order.subtotal || Number(order.vendor_base_total || 0) + Number(order.markup_total || 0)),
      gstAmountInr: Number(order.gst_amount ?? order.tax_amount ?? 0),
      deliveryFeeInr: Number(order.delivery_fee || 0),
      discountAmountInr: Number(order.discount_amount || 0),
      totalAmountInr: Number(order.total_amount ?? order.customer_total ?? 0),
      commissionPercent: Number(order.commission_percent || 0),
      commissionAmountInr: Number(order.commission_amount || 0),
      vendorPayoutInr: Number(order.vendor_payout || 0),
      razorpayPaymentId,
      paidAt: order.created_at ? String(order.created_at) : null,
      items: ((items || []) as Array<{ product_name: string; quantity: number; customer_price: number }>).map((it) => ({
        name: it.product_name,
        quantity: Number(it.quantity || 1),
        customerPrice: Number(it.customer_price || 0),
      })),
      customerOrdersSyncEnabled: config.syncCustomerOrders,
    });

    await enqueueZohoBillingSync(admin, mapped, { config, paymentStatus: "paid" });
  } catch {
    // Non-blocking: never fail a confirmed order payment
  }
}

export type ZohoSyncMetricsSummary = {
  migrationApplied: boolean;
  lastSuccessfulSyncAt: string | null;
  pendingCount: number;
  awaitingApprovalCount: number;
  syncedCount: number;
  failedCount: number;
};

export type ZohoOutboxViewRecord = {
  id: string;
  sourceTable: string;
  sourceRecordId: string;
  transactionType: string;
  sheplatesInvoiceNumber: string | null;
  sheplatesInvoiceKind: string | null;
  razorpayPaymentId: string | null;
  sheplatesEntityType: string;
  zohoContactId: string | null;
  zohoInvoiceId: string | null;
  zohoPaymentId: string | null;
  grossAmountInr: number;
  platformRevenueInr: number;
  vendorPayableInr: number;
  taxAmountInr: number;
  gstMode: string | null;
  sacHsnCode: string | null;
  syncStatus: string;
  syncMode: string;
  retryCount: number;
  lastError: string | null;
  lastErrorCode: string | null;
  syncedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Loads outbox counters & recent billing sync items for Admin UI and `/api/zoho/status`.
 * Degrades cleanly to zeroed metrics if `20261224000100_zoho_billing_sync_outbox.sql` is not yet applied.
 */
export async function getZohoSyncDashboardData(
  admin: SupabaseClient,
  options: { limit?: number; includeRecords?: boolean } = {},
): Promise<{ metrics: ZohoSyncMetricsSummary; records: ZohoOutboxViewRecord[] }> {
  const emptyMetrics: ZohoSyncMetricsSummary = {
    migrationApplied: false,
    lastSuccessfulSyncAt: null,
    pendingCount: 0,
    awaitingApprovalCount: 0,
    syncedCount: 0,
    failedCount: 0,
  };

  try {
    const [pendingRes, approvalRes, syncedRes, failedRes, lastSyncRes] = await Promise.all([
      admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "pending"),
      admin
        .from("zoho_billing_sync_outbox")
        .select("id", { count: "exact", head: true })
        .eq("sync_status", "awaiting_approval"),
      admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "synced"),
      admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "failed"),
      admin
        .from("zoho_billing_sync_outbox")
        .select("synced_at")
        .eq("sync_status", "synced")
        .not("synced_at", "is", null)
        .order("synced_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const firstErr = pendingRes.error || syncedRes.error || failedRes.error || approvalRes.error;
    if (firstErr) {
      if (/42P01|PGRST205|does not exist|schema cache/i.test(firstErr.message || firstErr.code || "")) {
        return { metrics: emptyMetrics, records: [] };
      }
      return { metrics: emptyMetrics, records: [] };
    }

    const metrics: ZohoSyncMetricsSummary = {
      migrationApplied: true,
      lastSuccessfulSyncAt: lastSyncRes.data?.synced_at ? String(lastSyncRes.data.synced_at) : null,
      pendingCount: pendingRes.count || 0,
      awaitingApprovalCount: approvalRes.count || 0,
      syncedCount: syncedRes.count || 0,
      failedCount: failedRes.count || 0,
    };

    if (!options.includeRecords) {
      return { metrics, records: [] };
    }

    const { data: rows } = await admin
      .from("zoho_billing_sync_outbox")
      .select(
        "id,source_table,source_record_id,transaction_type,sheplates_invoice_number,sheplates_invoice_kind,razorpay_payment_id,sheplates_entity_type,zoho_contact_id,zoho_invoice_id,zoho_payment_id,gross_amount_inr,platform_revenue_inr,vendor_payable_inr,tax_amount_inr,gst_mode,sac_hsn_code,sync_status,sync_mode,retry_count,last_error,last_error_code,synced_at,created_at,updated_at",
      )
      .order("created_at", { ascending: false })
      .limit(options.limit ?? 30);

    const records: ZohoOutboxViewRecord[] = (rows || []).map((r) => ({
      id: String(r.id),
      sourceTable: String(r.source_table),
      sourceRecordId: String(r.source_record_id),
      transactionType: String(r.transaction_type),
      sheplatesInvoiceNumber: r.sheplates_invoice_number ? String(r.sheplates_invoice_number) : null,
      sheplatesInvoiceKind: r.sheplates_invoice_kind ? String(r.sheplates_invoice_kind) : null,
      razorpayPaymentId: r.razorpay_payment_id ? String(r.razorpay_payment_id) : null,
      sheplatesEntityType: String(r.sheplates_entity_type),
      zohoContactId: r.zoho_contact_id ? String(r.zoho_contact_id) : null,
      zohoInvoiceId: r.zoho_invoice_id ? String(r.zoho_invoice_id) : null,
      zohoPaymentId: r.zoho_payment_id ? String(r.zoho_payment_id) : null,
      grossAmountInr: Number(r.gross_amount_inr || 0),
      platformRevenueInr: Number(r.platform_revenue_inr || 0),
      vendorPayableInr: Number(r.vendor_payable_inr || 0),
      taxAmountInr: Number(r.tax_amount_inr || 0),
      gstMode: r.gst_mode ? String(r.gst_mode) : null,
      sacHsnCode: r.sac_hsn_code ? String(r.sac_hsn_code) : null,
      syncStatus: String(r.sync_status),
      syncMode: String(r.sync_mode),
      retryCount: Number(r.retry_count || 0),
      lastError: r.last_error ? String(r.last_error) : null,
      lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
      syncedAt: r.synced_at ? String(r.synced_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));

    return { metrics, records };
  } catch {
    return { metrics: emptyMetrics, records: [] };
  }
}
