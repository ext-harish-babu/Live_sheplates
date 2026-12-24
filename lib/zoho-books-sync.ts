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
import { getRuntimeZohoRefreshToken, getZohoAccessToken, ZohoOAuthError } from "./zoho-oauth.ts";
import {
  verifyZohoInvoicePermissions,
  verifyZohoOrganizationConnection,
  type ZohoOrganizationInfo,
} from "./zoho-books-client.ts";
import {
  formatSubscriptionInvoiceTypeLabel,
  isPhase3LiveInvoiceEligible,
  mapCustomerOrderBillingToZoho,
  mapP0ActivationBillingToZoho,
  mapVendorSubscriptionBillingToZoho,
  resolveZohoPlaceOfSupply,
  validateZohoInvoiceAmountMatch,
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
  findInvoiceByReference(input: { organizationId: string; referenceNumber: string }): Promise<{
    invoiceId: string;
    invoiceNumber?: string;
    status: string;
    total?: number;
    invoiceUrl?: string;
  } | null>;
  createInvoice(input: { organizationId: string; contactId: string; record: ZohoMappedBillingRecord }): Promise<{
    invoiceId: string;
    invoiceNumber: string;
    status?: string;
    total?: number;
    invoiceUrl?: string;
  }>;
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
  invoices: Array<{
    invoiceId: string;
    invoiceNumber?: string;
    status?: string;
    organizationId: string;
    referenceNumber: string;
    contactId: string;
    total: number;
    sentEmail: boolean;
  }>;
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
      return hit
        ? {
            invoiceId: hit.invoiceId,
            invoiceNumber: hit.invoiceNumber || referenceNumber,
            status: hit.status || "sent",
            total: hit.total,
          }
        : null;
    },
    async createInvoice({ organizationId, contactId, record }) {
      await options?.beforeCall?.("createInvoice");
      const existing = store.invoices.find(
        (inv) => inv.organizationId === organizationId && inv.referenceNumber === record.sheplatesInvoiceNumber,
      );
      if (existing) {
        return {
          invoiceId: existing.invoiceId,
          invoiceNumber: existing.invoiceNumber || record.sheplatesInvoiceNumber,
          status: existing.status || "draft",
          total: existing.total,
        };
      }
      const invoiceId = idFor("mock_zinv");
      const invoiceNumber = `MOCK-INV-${store.invoices.length + 1}`;
      store.invoices.push({
        invoiceId,
        invoiceNumber,
        status: "draft",
        organizationId,
        referenceNumber: record.sheplatesInvoiceNumber,
        contactId,
        total: record.grossAmountInr,
        sentEmail: false,
      });
      return { invoiceId, invoiceNumber, status: "draft", total: record.grossAmountInr };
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

  function zohoInvoiceWebUrl(organizationId: string, invoiceId: string): string {
    const isIndia = config.apiBaseUrl.includes(".zohoapis.in") || config.accountsUrl.includes(".zoho.in");
    const host = isIndia ? "https://books.zoho.in" : "https://books.zoho.com";
    return `${host}/app/${organizationId}#/invoices/${invoiceId}`;
  }

  async function resolveIndiaGstTaxId(
    organizationId: string,
    taxPercentage: number,
    placeOfSupplyCode: string,
  ): Promise<{ taxId?: string; taxName?: string }> {
    if (!Number.isFinite(taxPercentage) || taxPercentage <= 0) return {};
    try {
      const data = await requestZoho("GET", "/settings/taxes", {
        organization_id: organizationId,
      });
      const rawTaxes = [
        ...((data.taxes as Array<Record<string, unknown>> | undefined) || []),
        ...((data.tax_groups as Array<Record<string, unknown>> | undefined) || []),
      ];
      const isInterState = placeOfSupplyCode.toUpperCase() !== "TN";
      const matchingPct = rawTaxes.filter((t) => Math.abs(Number(t.tax_percentage ?? -1) - taxPercentage) < 0.01);
      if (matchingPct.length === 0) return {};

      const preferred =
        matchingPct.find((t) => {
          const name = String(t.tax_name || t.tax_group_name || "").toUpperCase();
          return isInterState ? name.includes("IGST") : name.includes("GST") && !name.includes("IGST");
        }) || matchingPct[0];

      const id = preferred.tax_id || preferred.tax_group_id;
      const name = preferred.tax_name || preferred.tax_group_name;
      return id ? { taxId: String(id), taxName: name ? String(name) : undefined } : {};
    } catch {
      return {};
    }
  }

  return {
    mode: "live",
    async findContact({ organizationId, email, contactName }) {
      const cleanEmail = (email || "").trim();
      if (cleanEmail) {
        const byEmail = await requestZoho("GET", "/contacts", {
          organization_id: organizationId,
          email: cleanEmail,
        });
        const contactsByEmail = (byEmail.contacts as Array<{ contact_id?: string }> | undefined) || [];
        if (contactsByEmail[0]?.contact_id) {
          return { contactId: String(contactsByEmail[0].contact_id) };
        }
      }
      const byName = await requestZoho("GET", "/contacts", {
        organization_id: organizationId,
        contact_name: contactName,
      });
      const contactsByName = (byName.contacts as Array<{ contact_id?: string }> | undefined) || [];
      return contactsByName[0]?.contact_id ? { contactId: String(contactsByName[0].contact_id) } : null;
    },
    async createContact({ organizationId, contact }) {
      const placeCode = resolveZohoPlaceOfSupply(contact.gstin, contact.placeOfSupplyStateCode || "TN");
      const data = await requestZoho(
        "POST",
        "/contacts",
        { organization_id: organizationId },
        {
          contact_name: contact.contactName,
          company_name: contact.legalName || contact.companyName || contact.contactName,
          contact_type: "customer",
          gst_treatment: contact.gstTreatment,
          place_of_contact: placeCode,
          ...(contact.gstin ? { gst_no: contact.gstin } : {}),
          ...(contact.billingAddress ? { billing_address: { address: contact.billingAddress.slice(0, 490) } } : {}),
          ...(contact.contactEmail || contact.contactPhone
            ? {
                contact_persons: [
                  {
                    ...(contact.contactEmail ? { email: contact.contactEmail } : {}),
                    ...(contact.contactPhone ? { phone: contact.contactPhone } : {}),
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
      const invoices =
        (data.invoices as Array<{ invoice_id?: string; invoice_number?: string; status?: string; total?: number; invoice_url?: string }> | undefined) ||
        [];
      const hit = invoices[0];
      if (!hit?.invoice_id) return null;
      const invoiceId = String(hit.invoice_id);
      return {
        invoiceId,
        invoiceNumber: hit.invoice_number ? String(hit.invoice_number) : undefined,
        status: String(hit.status || "draft"),
        total: hit.total !== undefined ? Number(hit.total) : undefined,
        invoiceUrl: hit.invoice_url ? String(hit.invoice_url) : zohoInvoiceWebUrl(organizationId, invoiceId),
      };
    },
    async createInvoice({ organizationId, contactId, record }) {
      const placeOfSupply = resolveZohoPlaceOfSupply(
        record.contact.gstin,
        record.contact.placeOfSupplyStateCode || "TN",
      );
      const firstLineTaxPct = Number(record.lineItems[0]?.tax_percentage ?? 0);
      const taxMatch = await resolveIndiaGstTaxId(organizationId, firstLineTaxPct, placeOfSupply);

      // Strictly Draft status & never auto-email (`send=false`, `status="draft"`)
      const data = await requestZoho(
        "POST",
        "/invoices",
        { organization_id: organizationId, send: "false" },
        {
          customer_id: contactId,
          reference_number: record.sheplatesInvoiceNumber,
          date: record.paymentDate,
          status: "draft",
          place_of_supply: placeOfSupply,
          gst_treatment: record.contact.gstTreatment,
          ...(record.contact.gstin ? { gst_no: record.contact.gstin } : {}),
          currency_code: record.currency,
          line_items: record.lineItems.map((li) => ({
            name: li.name,
            description: li.description,
            hsn_or_sac: li.hsn_or_sac,
            product_type: "service",
            quantity: li.quantity,
            rate: li.rate,
            ...(taxMatch.taxId ? { tax_id: taxMatch.taxId } : {}),
            ...(taxMatch.taxName ? { tax_name: taxMatch.taxName } : li.tax_name ? { tax_name: li.tax_name } : {}),
            ...(li.tax_percentage !== undefined ? { tax_percentage: li.tax_percentage } : {}),
          })),
          notes: record.notes.join("\n"),
        },
      );
      const inv = data.invoice as
        | { invoice_id?: string; invoice_number?: string; status?: string; total?: number; invoice_url?: string }
        | undefined;
      if (!inv?.invoice_id) throw new ZohoSyncTransportError("MALFORMED_RESPONSE", "Missing Zoho invoice_id.");

      if (inv.total !== undefined && inv.total !== null) {
        const amtCheck = validateZohoInvoiceAmountMatch(record.grossAmountInr, Number(inv.total));
        if (!amtCheck.matched) {
          throw new ZohoSyncTransportError(
            "AMOUNT_MISMATCH",
            `Zoho Draft invoice total (${Number(inv.total).toFixed(2)}) differs from Sheplates total (${record.grossAmountInr.toFixed(2)}) by ₹${amtCheck.differenceInr.toFixed(2)}.`,
            { status: 422, retryable: false, ambiguous: false },
          );
        }
      }

      const invoiceId = String(inv.invoice_id);
      return {
        invoiceId,
        invoiceNumber: String(inv.invoice_number || record.sheplatesInvoiceNumber),
        status: String(inv.status || "draft"),
        total: inv.total !== undefined ? Number(inv.total) : record.grossAmountInr,
        invoiceUrl: inv.invoice_url ? String(inv.invoice_url) : zohoInvoiceWebUrl(organizationId, invoiceId),
      };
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
    skipPaymentRecord?: boolean;
  },
): Promise<{
  status: "synced" | "failed" | "skipped";
  zohoContactId?: string;
  zohoInvoiceId?: string;
  zohoInvoiceNumber?: string;
  zohoInvoiceStatus?: string;
  zohoInvoiceUrl?: string;
  zohoPaymentId?: string;
  error?: string;
}> {
  const rowStatus = String(outboxRow.sync_status || "");
  if (rowStatus === "synced") {
    return {
      status: "skipped",
      zohoContactId: outboxRow.zoho_contact_id ? String(outboxRow.zoho_contact_id) : undefined,
      zohoInvoiceId: outboxRow.zoho_invoice_id ? String(outboxRow.zoho_invoice_id) : undefined,
      zohoInvoiceNumber: outboxRow.zoho_invoice_number ? String(outboxRow.zoho_invoice_number) : undefined,
      zohoInvoiceStatus: outboxRow.zoho_invoice_status ? String(outboxRow.zoho_invoice_status) : undefined,
      zohoInvoiceUrl: outboxRow.zoho_invoice_url ? String(outboxRow.zoho_invoice_url) : undefined,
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
  const skipPayment = Boolean(options.skipPaymentRecord || transport.mode === "live");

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
    let invoiceNumber = outboxRow.zoho_invoice_number ? String(outboxRow.zoho_invoice_number) : "";
    let invoiceStatus = outboxRow.zoho_invoice_status ? String(outboxRow.zoho_invoice_status) : "draft";
    let invoiceUrl = outboxRow.zoho_invoice_url ? String(outboxRow.zoho_invoice_url) : "";
    if (!invoiceId) {
      const existingInv = await transport.findInvoiceByReference({
        organizationId: orgId,
        referenceNumber: record.sheplatesInvoiceNumber,
      });
      if (existingInv) {
        invoiceId = existingInv.invoiceId;
        invoiceNumber = existingInv.invoiceNumber || record.sheplatesInvoiceNumber;
        invoiceStatus = existingInv.status || "draft";
        invoiceUrl = existingInv.invoiceUrl || "";
      } else {
        const createdInv = await transport.createInvoice({ organizationId: orgId, contactId, record });
        invoiceId = createdInv.invoiceId;
        invoiceNumber = createdInv.invoiceNumber || record.sheplatesInvoiceNumber;
        invoiceStatus = createdInv.status || "draft";
        invoiceUrl = createdInv.invoiceUrl || "";
      }
    }

    // 3. Payment find-or-create ONLY in mock mode (Phase 3 excludes payment record creation in Zoho)
    let paymentId = outboxRow.zoho_payment_id ? String(outboxRow.zoho_payment_id) : "";
    if (!skipPayment && !paymentId) {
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

    const baseSuccessPatch: Record<string, unknown> = {
      zoho_contact_id: contactId,
      zoho_invoice_id: invoiceId,
      zoho_payment_id: paymentId || null,
      sync_status: "synced",
      sync_mode: transport.mode,
      last_error: null,
      last_error_code: null,
      synced_at: nowIso,
      updated_at: nowIso,
    };

    const phase3SuccessRes = await admin
      .from("zoho_billing_sync_outbox")
      .update({
        ...baseSuccessPatch,
        zoho_invoice_number: invoiceNumber || null,
        zoho_invoice_status: invoiceStatus || "draft",
        zoho_invoice_url: invoiceUrl || null,
        last_sync_error: null,
        processing_started_at: null,
      })
      .eq("id", rowId);

    if (phase3SuccessRes?.error && /zoho_invoice_number|last_sync_error|processing_started_at/i.test(phase3SuccessRes.error.message || "")) {
      await admin.from("zoho_billing_sync_outbox").update(baseSuccessPatch).eq("id", rowId);
    }

    return {
      status: "synced",
      zohoContactId: contactId,
      zohoInvoiceId: invoiceId,
      zohoInvoiceNumber: invoiceNumber || undefined,
      zohoInvoiceStatus: invoiceStatus || undefined,
      zohoInvoiceUrl: invoiceUrl || undefined,
      zohoPaymentId: paymentId || undefined,
    };
  } catch (err) {
    const nextRetryCount = Number(outboxRow.retry_count || 0) + 1;
    const tErr =
      err instanceof ZohoSyncTransportError
        ? err
        : err instanceof ZohoOAuthError
          ? new ZohoSyncTransportError(err.code, err.message, { status: err.status, retryable: err.status >= 500 || err.status === 429 })
          : new ZohoSyncTransportError(
              "ZOHO_SYNC_ERROR",
              sanitizeZohoError(err, [options.config.clientSecret, options.config.refreshToken]),
            );
    const delayMs = computeRetryBackoffMs(nextRetryCount, tErr.retryAfterSeconds);
    const nextRetryAt = new Date(nowMs + delayMs).toISOString();
    const cleanErr = sanitizeZohoError(tErr.message, [options.config.clientSecret, options.config.refreshToken]);

    const baseFailPatch: Record<string, unknown> = {
      sync_status: "failed",
      retry_count: nextRetryCount,
      next_retry_at: nextRetryAt,
      last_error: cleanErr,
      last_error_code: tErr.code,
      updated_at: nowIso,
    };

    const failRes = await admin
      .from("zoho_billing_sync_outbox")
      .update({
        ...baseFailPatch,
        last_sync_error: cleanErr,
        processing_started_at: null,
      })
      .eq("id", rowId);

    if (failRes?.error && /last_sync_error|processing_started_at/i.test(failRes.error.message || "")) {
      await admin.from("zoho_billing_sync_outbox").update(baseFailPatch).eq("id", rowId);
    }

    return { status: "failed", error: cleanErr };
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
  const transport = options?.transport ?? createMockZohoWriteTransport();

  if (config.syncEnabled && config.syncMode === "live" && !config.autoLiveBatchEnabled && !options?.transport) {
    throw new ZohoSyncTransportError(
      "AUTO_LIVE_BATCH_DISABLED",
      "Automatic live batch synchronization is disabled in Phase 3. Use Super Admin single-invoice approval.",
      { status: 403, retryable: false },
    );
  }

  const { data: rows, error } = await admin
    .from("zoho_billing_sync_outbox")
    .select("*")
    .eq("sync_mode", transport.mode)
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
  const isLiveRow = String(row.sync_mode || "mock") === "live";
  if (isLiveRow && !isPhase3LiveInvoiceEligible(String(row.source_table || ""), String(row.transaction_type || ""))) {
    throw new ZohoSyncTransportError(
      "SCOPE_EXCLUDED",
      "Only vendor subscription and Taster (P0) activation invoices can be live-synced in Phase 3.",
      { status: 403, retryable: false },
    );
  }
  const transport =
    options?.transport ??
    (isLiveRow
      ? createLiveZohoWriteTransport({ config })
      : createMockZohoWriteTransport());

  if (isLiveRow && !options?.transport) {
    await verifyZohoInvoicePermissions({ config });
  }

  await admin
    .from("zoho_billing_sync_outbox")
    .update({ last_retried_by: actorUserId, sync_status: "pending", next_retry_at: new Date().toISOString() })
    .eq("id", recordId);

  const retryResult = await syncZohoOutboxRecord(
    admin,
    { ...row, sync_status: "pending" },
    { transport, config, nowMs: options?.nowMs, skipPaymentRecord: isLiveRow },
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
// Shared Vendor Billing Profile Loader (non-confidential billing fields only; never fetches KYC/PAN/bank files)
// ----------------------------------------------------------------------------------------------------------------

type VendorBillingDetails = {
  vendorId: string;
  vendorName: string;
  legalBusinessName: string;
  tradeName: string;
  businessEmail: string | null;
  contactPhone: string | null;
  billingAddress: string | null;
  gstRegistered: boolean;
  gstin: string | null;
};

async function loadVendorBillingDetailsForZoho(
  admin: SupabaseClient,
  vendorId: string,
  fallback?: { email?: string | null; phone?: string | null; name?: string | null },
): Promise<VendorBillingDetails> {
  const cleanVendorId = String(vendorId || "");
  if (!cleanVendorId) {
    const nm = fallback?.name || "Vendor";
    return {
      vendorId: "",
      vendorName: nm,
      legalBusinessName: nm,
      tradeName: nm,
      businessEmail: fallback?.email || null,
      contactPhone: fallback?.phone || null,
      billingAddress: null,
      gstRegistered: false,
      gstin: null,
    };
  }

  const vendorSel = await admin
    .from("vendors")
    .select("id,name,legal_business_name,trade_name,phone,address,gst_registered,owner_id,p0_business_email,p0_contact_phone")
    .eq("id", cleanVendorId)
    .maybeSingle();

  const vendor =
    vendorSel.error && /legal_business_name|trade_name|gst_registered|p0_/i.test(vendorSel.error.message || "")
      ? (await admin.from("vendors").select("id,name,phone,address,owner_id").eq("id", cleanVendorId).maybeSingle()).data
      : vendorSel.data;

  const [compRes, businessDocRes] = await Promise.all([
    admin
      .from("vendor_compliance_profiles")
      .select(
        "legal_business_name,trade_name,business_email,contact_phone,registered_address,principal_address,same_as_registered_address,gst_registered,gstin",
      )
      .eq("vendor_id", cleanVendorId)
      .maybeSingle()
      .then((r) => (r.error ? { data: null } : r), () => ({ data: null })),
    admin
      .from("vendor_documents")
      .select("document_number")
      .eq("vendor_id", cleanVendorId)
      .eq("document_type", "business_details")
      .maybeSingle()
      .then((r) => (r.error ? { data: null } : r), () => ({ data: null })),
  ]);

  const v = (vendor || {}) as Record<string, unknown>;
  const c = (compRes.data || {}) as Record<string, unknown>;

  let ownerEmail = "";
  if (v.owner_id) {
    const u = await admin.auth.admin.getUserById(String(v.owner_id)).catch(() => null);
    ownerEmail = u?.data?.user?.email || "";
  }

  const vendorName = String(v.name || fallback?.name || "Vendor");
  const tradeName = String(c.trade_name || v.trade_name || vendorName);
  const legalBusinessName = String(c.legal_business_name || v.legal_business_name || tradeName);
  const businessEmail =
    String(c.business_email || fallback?.email || v.p0_business_email || ownerEmail || "").trim() || null;
  const contactPhone =
    String(c.contact_phone || v.p0_contact_phone || v.phone || fallback?.phone || "").trim() || null;
  const billingAddress =
    String(
      (c.same_as_registered_address ? c.registered_address : c.registered_address || c.principal_address) ||
        v.address ||
        "",
    ).trim() || null;
  const gstin =
    String(c.gstin || businessDocRes.data?.document_number || "").trim().toUpperCase() || null;
  const gstRegistered = Boolean(c.gst_registered ?? v.gst_registered ?? Boolean(gstin));

  return {
    vendorId: cleanVendorId,
    vendorName,
    legalBusinessName,
    tradeName,
    businessEmail,
    contactPhone,
    billingAddress,
    gstRegistered,
    gstin,
  };
}

function mapSubscriptionPaymentRowWithVendor(
  paymentRow: Record<string, unknown>,
  billing: VendorBillingDetails,
): ZohoMappedBillingRecord {
  return mapVendorSubscriptionBillingToZoho({
    paymentId: String(paymentRow.id),
    vendorId: billing.vendorId || String(paymentRow.vendor_id || ""),
    vendorName: billing.vendorName,
    legalBusinessName: billing.legalBusinessName,
    tradeName: billing.tradeName,
    billingAddress: billing.billingAddress,
    gstRegistered: billing.gstRegistered,
    vendorEmail: billing.businessEmail,
    vendorPhone: billing.contactPhone,
    vendorGstin: billing.gstin,
    planCode: String(paymentRow.plan_code || "crave"),
    billingCycle: paymentRow.billing_cycle ? String(paymentRow.billing_cycle) : "monthly",
    changeType: paymentRow.change_type ? String(paymentRow.change_type) : "onboarding",
    baseAmountInr: Number(paymentRow.base_amount_inr || 0),
    gstPercent: Number(paymentRow.gst_percent || 18),
    gstAmountInr: Number(paymentRow.gst_amount_inr || 0),
    totalAmountInr: Number(paymentRow.total_amount_inr || 0),
    razorpayPaymentId: String(paymentRow.razorpay_payment_id || ""),
    razorpayOrderId: paymentRow.razorpay_order_id ? String(paymentRow.razorpay_order_id) : null,
    paymentReference: paymentRow.payment_reference ? String(paymentRow.payment_reference) : null,
    periodStart: paymentRow.period_start ? String(paymentRow.period_start) : null,
    periodEnd: paymentRow.period_end ? String(paymentRow.period_end) : null,
    paidAt: paymentRow.paid_at ? String(paymentRow.paid_at) : null,
  });
}

function mapP0PaymentRowWithVendor(
  p0PaymentRow: Record<string, unknown>,
  billing: VendorBillingDetails,
): ZohoMappedBillingRecord {
  return mapP0ActivationBillingToZoho({
    paymentId: String(p0PaymentRow.id),
    vendorId: billing.vendorId || String(p0PaymentRow.vendor_id || ""),
    vendorName: billing.vendorName,
    legalBusinessName: billing.legalBusinessName,
    tradeName: billing.tradeName,
    billingAddress: billing.billingAddress,
    gstRegistered: billing.gstRegistered,
    vendorGstin: billing.gstin,
    businessEmail: String(p0PaymentRow.sent_to_email || billing.businessEmail || ""),
    contactPhone: billing.contactPhone,
    planCode: String(p0PaymentRow.plan_code || "taster"),
    paymentReference: String(p0PaymentRow.payment_reference || p0PaymentRow.id),
    baseAmountInr: Number(p0PaymentRow.base_amount_inr || 0),
    gstPercent: Number(p0PaymentRow.gst_percent || 18),
    gstAmountInr: Number(p0PaymentRow.gst_amount_inr || 0),
    totalAmountInr: Number(p0PaymentRow.total_amount_inr || 0),
    razorpayPaymentId: String(p0PaymentRow.razorpay_payment_id || ""),
    razorpayOrderId: p0PaymentRow.razorpay_order_id ? String(p0PaymentRow.razorpay_order_id) : null,
    paidAt: p0PaymentRow.paid_at ? String(p0PaymentRow.paid_at) : null,
  });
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

    const billing = await loadVendorBillingDetailsForZoho(admin, vendorId);
    const mapped = mapSubscriptionPaymentRowWithVendor(paymentRow, billing);

    // Phase 3 guardrail: automatic enqueue hooks ALWAYS queue into 'mock' unless autoLiveBatchEnabled
    await enqueueZohoBillingSync(admin, mapped, {
      config: { ...config, syncMode: "mock" },
      paymentStatus: "paid",
    });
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
    const billing = await loadVendorBillingDetailsForZoho(admin, vendorId, {
      email: p0PaymentRow.sent_to_email ? String(p0PaymentRow.sent_to_email) : null,
    });
    const mapped = mapP0PaymentRowWithVendor(p0PaymentRow, billing);

    await enqueueZohoBillingSync(admin, mapped, {
      config: { ...config, syncMode: "mock" },
      paymentStatus: "paid",
    });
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
  phase3MigrationApplied?: boolean;
  lastSuccessfulSyncAt: string | null;
  pendingCount: number;
  awaitingApprovalCount: number;
  syncedCount: number;
  failedCount: number;
  liveSyncedCount?: number;
  mockSyncedCount?: number;
  liveFailedCount?: number;
};

export type ZohoOutboxViewRecord = {
  id: string;
  sourceTable: string;
  sourceRecordId: string;
  transactionType: string;
  vendorName: string | null;
  invoiceTypeLabel: string | null;
  sheplatesInvoiceNumber: string | null;
  sheplatesInvoiceKind: string | null;
  razorpayPaymentId: string | null;
  sheplatesEntityType: string;
  zohoContactId: string | null;
  zohoInvoiceId: string | null;
  zohoInvoiceNumber: string | null;
  zohoInvoiceStatus: string | null;
  zohoInvoiceUrl: string | null;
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
  lastSyncError: string | null;
  lastErrorCode: string | null;
  syncedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ZohoEligibleLiveInvoice = {
  sourceTable: "vendor_subscription_payments" | "p0_vendor_payments";
  sourceRecordId: string;
  vendorId: string;
  vendorName: string;
  legalBusinessName: string;
  invoiceTypeLabel: string;
  sheplatesInvoiceNumber: string;
  planCode: string;
  billingCycle: string;
  periodStart: string | null;
  periodEnd: string | null;
  sacCode: string;
  baseAmountInr: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  razorpayPaymentId: string;
  paidAt: string | null;
  // Separate live vs mock states — mocked syncs NEVER count as live synced
  liveOutboxId: string | null;
  liveStatus: "not_synced" | "processing" | "synced" | "failed";
  zohoInvoiceId: string | null;
  zohoInvoiceNumber: string | null;
  zohoInvoiceStatus: string | null;
  zohoInvoiceUrl: string | null;
  zohoContactId: string | null;
  liveSyncedAt: string | null;
  liveError: string | null;
  mockStatus: string | null;
  mockZohoInvoiceId: string | null;
};

export type ZohoLiveInvoicePreview = {
  eligible: true;
  alreadyLiveSynced: boolean;
  connectedOrganization: ZohoOrganizationInfo | null;
  organizationId: string;
  organizationCheckError: string | null;
  sourceTable: "vendor_subscription_payments" | "p0_vendor_payments";
  sourceRecordId: string;
  vendorId: string;
  vendorName: string;
  legalBusinessName: string;
  businessEmail: string | null;
  contactPhone: string | null;
  billingAddress: string | null;
  gstRegistered: boolean;
  gstin: string | null;
  placeOfSupplyCode: string;
  invoiceType: string;
  sheplatesInvoiceNumber: string;
  invoiceDate: string;
  planName: string;
  billingCycle: string;
  periodStart: string | null;
  periodEnd: string | null;
  description: string;
  sacCode: string;
  baseAmountInr: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  razorpayPaymentReference: string;
  targetZohoInvoiceStatus: "draft";
  sendEmailToVendor: false;
  createPaymentRecord: false;
  previouslyMockSynced: boolean;
  existingLiveOutboxId: string | null;
  existingZohoInvoiceNumber: string | null;
};

function mapOutboxRowToView(r: Record<string, unknown>): ZohoOutboxViewRecord {
  const snapshot = (r.payload_snapshot || {}) as Record<string, unknown>;
  const contact = (snapshot.contact || {}) as Record<string, unknown>;
  const metadata = (snapshot.metadata || {}) as Record<string, unknown>;
  const vendorName =
    (metadata.vendorName ? String(metadata.vendorName) : null) ||
    (contact.contactName ? String(contact.contactName) : null);
  const invoiceTypeLabel =
    (metadata.invoiceTypeLabel ? String(metadata.invoiceTypeLabel) : null) ||
    (String(r.transaction_type || "") === "p0_activation"
      ? "Taster (P0) Activation Fee Invoice"
      : formatSubscriptionInvoiceTypeLabel(metadata.changeType ? String(metadata.changeType) : null));
  const errStr = r.last_sync_error
    ? String(r.last_sync_error)
    : r.last_error
      ? String(r.last_error)
      : null;

  return {
    id: String(r.id),
    sourceTable: String(r.source_table),
    sourceRecordId: String(r.source_record_id),
    transactionType: String(r.transaction_type),
    vendorName,
    invoiceTypeLabel,
    sheplatesInvoiceNumber: r.sheplates_invoice_number ? String(r.sheplates_invoice_number) : null,
    sheplatesInvoiceKind: r.sheplates_invoice_kind ? String(r.sheplates_invoice_kind) : null,
    razorpayPaymentId: r.razorpay_payment_id ? String(r.razorpay_payment_id) : null,
    sheplatesEntityType: String(r.sheplates_entity_type),
    zohoContactId: r.zoho_contact_id ? String(r.zoho_contact_id) : null,
    zohoInvoiceId: r.zoho_invoice_id ? String(r.zoho_invoice_id) : null,
    zohoInvoiceNumber: r.zoho_invoice_number ? String(r.zoho_invoice_number) : null,
    zohoInvoiceStatus: r.zoho_invoice_status ? String(r.zoho_invoice_status) : null,
    zohoInvoiceUrl: r.zoho_invoice_url ? String(r.zoho_invoice_url) : null,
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
    lastError: errStr,
    lastSyncError: errStr,
    lastErrorCode: r.last_error_code ? String(r.last_error_code) : null,
    syncedAt: r.synced_at ? String(r.synced_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/**
 * Builds an authoritative Phase 3 Zoho billing record directly from source DB tables.
 * Strictly permits ONLY `vendor_subscription_payments` and `p0_vendor_payments`.
 */
export async function buildPhase3MappedInvoiceFromSource(
  admin: SupabaseClient,
  sourceTable: string,
  sourceRecordId: string,
): Promise<{ mapped: ZohoMappedBillingRecord; billing: VendorBillingDetails }> {
  if (sourceTable !== "vendor_subscription_payments" && sourceTable !== "p0_vendor_payments") {
    throw new ZohoSyncTransportError(
      "SCOPE_EXCLUDED",
      "Only Vendor Subscription and Taster (P0) activation invoices are permitted in Phase 3.",
      { status: 403, retryable: false },
    );
  }

  const { data: row, error } = await admin
    .from(sourceTable)
    .select("*")
    .eq("id", sourceRecordId)
    .maybeSingle();

  if (error || !row) {
    throw new ZohoSyncTransportError("NOT_FOUND", "Source payment invoice record not found.", {
      status: 404,
      retryable: false,
    });
  }
  if (String(row.status || "") !== "paid" || !row.razorpay_payment_id) {
    throw new ZohoSyncTransportError(
      "UNPAID_RECORD",
      "Only verified paid invoices can be synchronized to Zoho Books.",
      { status: 400, retryable: false },
    );
  }

  const billing = await loadVendorBillingDetailsForZoho(admin, String(row.vendor_id || ""), {
    email: row.sent_to_email ? String(row.sent_to_email) : null,
  });

  const mapped =
    sourceTable === "vendor_subscription_payments"
      ? mapSubscriptionPaymentRowWithVendor(row as Record<string, unknown>, billing)
      : mapP0PaymentRowWithVendor(row as Record<string, unknown>, billing);

  if (!isPhase3LiveInvoiceEligible(mapped.sourceTable, mapped.transactionType)) {
    throw new ZohoSyncTransportError("SCOPE_EXCLUDED", "Transaction type excluded in Phase 3.", {
      status: 403,
      retryable: false,
    });
  }

  return { mapped, billing };
}

/**
 * Lists eligible Phase 3 paid subscription & P0 invoices along with their independent
 * `live` vs `mock` sync states (mocked records NEVER count as synced in live mode).
 */
export async function listPhase3EligibleInvoices(
  admin: SupabaseClient,
  options: { limit?: number } = {},
): Promise<ZohoEligibleLiveInvoice[]> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const [subRes, p0Res, outboxRes] = await Promise.all([
    admin
      .from("vendor_subscription_payments")
      .select("*")
      .eq("status", "paid")
      .order("paid_at", { ascending: false })
      .limit(limit),
    admin
      .from("p0_vendor_payments")
      .select("*")
      .eq("status", "paid")
      .order("paid_at", { ascending: false })
      .limit(limit),
    admin
      .from("zoho_billing_sync_outbox")
      .select("*")
      .in("source_table", ["vendor_subscription_payments", "p0_vendor_payments"])
      .order("updated_at", { ascending: false })
      .then((r) => (r.error ? { data: [] } : r), () => ({ data: [] })),
  ]);

  const paidRows: Array<{ table: "vendor_subscription_payments" | "p0_vendor_payments"; row: Record<string, unknown> }> = [
    ...((subRes.data || []) as Array<Record<string, unknown>>)
      .filter((r) => Boolean(r.razorpay_payment_id))
      .map((row) => ({ table: "vendor_subscription_payments" as const, row })),
    ...((p0Res.data || []) as Array<Record<string, unknown>>)
      .filter((r) => Boolean(r.razorpay_payment_id))
      .map((row) => ({ table: "p0_vendor_payments" as const, row })),
  ];

  const vendorIds = Array.from(
    new Set(paidRows.map((p) => String(p.row.vendor_id || "")).filter(Boolean)),
  );
  const vendorMap = new Map<string, { name: string; legalName: string }>();
  if (vendorIds.length > 0) {
    const vSel = await admin
      .from("vendors")
      .select("id,name,legal_business_name")
      .in("id", vendorIds)
      .then(
        async (res) =>
          res.error && /legal_business_name/i.test(res.error.message || "")
            ? admin.from("vendors").select("id,name").in("id", vendorIds)
            : res,
        () => ({ data: [] }),
      );
    for (const v of (vSel.data || []) as Array<Record<string, unknown>>) {
      const name = String(v.name || "Vendor");
      vendorMap.set(String(v.id), {
        name,
        legalName: String(v.legal_business_name || name),
      });
    }
  }

  const liveByKey = new Map<string, Record<string, unknown>>();
  const mockByKey = new Map<string, Record<string, unknown>>();
  for (const r of (outboxRes.data || []) as Array<Record<string, unknown>>) {
    const key = `${String(r.source_table)}:${String(r.source_record_id)}`;
    if (String(r.sync_mode || "mock") === "live") {
      if (!liveByKey.has(key)) liveByKey.set(key, r);
    } else {
      if (!mockByKey.has(key)) mockByKey.set(key, r);
    }
  }

  const items: ZohoEligibleLiveInvoice[] = paidRows.map(({ table, row }) => {
    const id = String(row.id);
    const key = `${table}:${id}`;
    const vendorId = String(row.vendor_id || "");
    const vInfo = vendorMap.get(vendorId) || { name: "Vendor", legalName: "Vendor" };
    const billing = {
      vendorId,
      vendorName: vInfo.name,
      legalBusinessName: vInfo.legalName,
      tradeName: vInfo.name,
      businessEmail: null,
      contactPhone: null,
      billingAddress: null,
      gstRegistered: false,
      gstin: null,
    };
    const mapped =
      table === "vendor_subscription_payments"
        ? mapSubscriptionPaymentRowWithVendor(row, billing)
        : mapP0PaymentRowWithVendor(row, billing);
    const meta = mapped.metadata as Record<string, unknown>;
    const liveRow = liveByKey.get(key);
    const mockRow = mockByKey.get(key);

    const liveStatusRaw = liveRow ? String(liveRow.sync_status || "not_synced") : "not_synced";
    const liveStatus: ZohoEligibleLiveInvoice["liveStatus"] =
      liveStatusRaw === "synced" || liveStatusRaw === "failed" || liveStatusRaw === "processing"
        ? liveStatusRaw
        : "not_synced";

    const liveErr = liveRow
      ? liveRow.last_sync_error
        ? String(liveRow.last_sync_error)
        : liveRow.last_error
          ? String(liveRow.last_error)
          : null
      : null;

    return {
      sourceTable: table,
      sourceRecordId: id,
      vendorId,
      vendorName: vInfo.name,
      legalBusinessName: vInfo.legalName,
      invoiceTypeLabel: String(meta.invoiceTypeLabel || mapped.transactionType),
      sheplatesInvoiceNumber: mapped.sheplatesInvoiceNumber,
      planCode: String(meta.planCode || ""),
      billingCycle: String(meta.billingCycle || ""),
      periodStart: row.period_start ? String(row.period_start) : null,
      periodEnd: row.period_end ? String(row.period_end) : null,
      sacCode: mapped.sacHsnCode,
      baseAmountInr: Number(meta.baseAmountInr ?? mapped.platformRevenueInr),
      gstPercent: Number(meta.gstPercent ?? 18),
      gstAmountInr: mapped.taxAmountInr,
      totalAmountInr: mapped.grossAmountInr,
      razorpayPaymentId: mapped.razorpayPaymentId,
      paidAt: row.paid_at ? String(row.paid_at) : null,
      liveOutboxId: liveRow ? String(liveRow.id) : null,
      liveStatus,
      zohoInvoiceId: liveRow?.zoho_invoice_id ? String(liveRow.zoho_invoice_id) : null,
      zohoInvoiceNumber: liveRow?.zoho_invoice_number ? String(liveRow.zoho_invoice_number) : null,
      zohoInvoiceStatus: liveRow?.zoho_invoice_status ? String(liveRow.zoho_invoice_status) : null,
      zohoInvoiceUrl: liveRow?.zoho_invoice_url ? String(liveRow.zoho_invoice_url) : null,
      zohoContactId: liveRow?.zoho_contact_id ? String(liveRow.zoho_contact_id) : null,
      liveSyncedAt: liveRow?.synced_at ? String(liveRow.synced_at) : null,
      liveError: liveErr,
      mockStatus: mockRow ? String(mockRow.sync_status || null) : null,
      mockZohoInvoiceId: mockRow?.zoho_invoice_id ? String(mockRow.zoho_invoice_id) : null,
    };
  });

  items.sort((a, b) => String(b.paidAt || "").localeCompare(String(a.paidAt || "")));
  return items.slice(0, limit);
}

/**
 * Generates a read-only confirmation preview for ONE Super Admin selected eligible invoice
 * before any live Zoho write is executed.
 */
export async function previewPhase3InvoiceForLiveSync(
  admin: SupabaseClient,
  options: {
    sourceTable: string;
    sourceRecordId: string;
    config?: ZohoConfig;
    verifyLiveOrg?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<ZohoLiveInvoicePreview> {
  const config =
    options.config ??
    getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });

  const { mapped, billing } = await buildPhase3MappedInvoiceFromSource(
    admin,
    options.sourceTable,
    options.sourceRecordId,
  );

  let connectedOrganization: ZohoOrganizationInfo | null = null;
  let organizationCheckError: string | null = null;
  if (options.verifyLiveOrg !== false && config.configured && config.hasRefreshToken) {
    try {
      const res = await verifyZohoOrganizationConnection({ config, fetchImpl: options.fetchImpl });
      connectedOrganization = res.organization;
    } catch (err) {
      organizationCheckError = sanitizeZohoError(err, [config.clientSecret, config.refreshToken]);
    }
  }

  const outboxRows = await admin
    .from("zoho_billing_sync_outbox")
    .select("id,sync_mode,sync_status,zoho_invoice_number")
    .eq("source_table", options.sourceTable)
    .eq("source_record_id", options.sourceRecordId)
    .then((r) => (r.error ? { data: [] } : r), () => ({ data: [] }));

  const rows = (outboxRows.data || []) as Array<Record<string, unknown>>;
  const liveRow = rows.find((r) => String(r.sync_mode) === "live");
  const mockRow = rows.find((r) => String(r.sync_mode) === "mock");
  const meta = mapped.metadata as Record<string, unknown>;
  const firstLine = mapped.lineItems[0];

  return {
    eligible: true,
    alreadyLiveSynced: liveRow?.sync_status === "synced",
    connectedOrganization,
    organizationId: config.organizationId || "",
    organizationCheckError,
    sourceTable: mapped.sourceTable as "vendor_subscription_payments" | "p0_vendor_payments",
    sourceRecordId: mapped.sourceRecordId,
    vendorId: billing.vendorId,
    vendorName: billing.vendorName,
    legalBusinessName: billing.legalBusinessName,
    businessEmail: billing.businessEmail,
    contactPhone: billing.contactPhone,
    billingAddress: billing.billingAddress,
    gstRegistered: billing.gstRegistered,
    gstin: billing.gstin,
    placeOfSupplyCode: mapped.contact.placeOfSupplyStateCode || "TN",
    invoiceType: String(meta.invoiceTypeLabel || mapped.transactionType),
    sheplatesInvoiceNumber: mapped.sheplatesInvoiceNumber,
    invoiceDate: mapped.paymentDate,
    planName: String(meta.planName || ""),
    billingCycle: String(meta.billingCycle || ""),
    periodStart: meta.periodStart ? String(meta.periodStart) : null,
    periodEnd: meta.periodEnd ? String(meta.periodEnd) : null,
    description: firstLine?.description || mapped.notes[0] || "",
    sacCode: mapped.sacHsnCode,
    baseAmountInr: Number(meta.baseAmountInr ?? mapped.platformRevenueInr),
    gstPercent: Number(meta.gstPercent ?? 18),
    gstAmountInr: mapped.taxAmountInr,
    totalAmountInr: mapped.grossAmountInr,
    razorpayPaymentReference: mapped.razorpayPaymentId,
    targetZohoInvoiceStatus: "draft",
    sendEmailToVendor: false,
    createPaymentRecord: false,
    previouslyMockSynced: mockRow?.sync_status === "synced",
    existingLiveOutboxId: liveRow ? String(liveRow.id) : null,
    existingZohoInvoiceNumber: liveRow?.zoho_invoice_number ? String(liveRow.zoho_invoice_number) : null,
  };
}

/**
 * Controlled single-invoice LIVE Zoho Books Draft invoice creation.
 * - Requires explicit Super Admin confirmation (`confirmed: true`).
 * - Strictly excludes Customer orders, Food Drops, Weekly Meal Plans, Payments, Refunds & Settlements.
 * - Creates Draft invoice only (no email, no customer payment record).
 * - Never considers previously mocked syncs as already live-synced.
 * - Prevents duplicate and concurrent writes on the same invoice.
 */
export async function syncSingleApprovedInvoiceToZohoLive(
  admin: SupabaseClient,
  input: {
    sourceTable: string;
    sourceRecordId: string;
    actorUserId: string;
    confirmed: boolean;
    transport?: ZohoWriteTransport;
    config?: ZohoConfig;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  },
): Promise<{
  status: "synced" | "already_synced" | "failed";
  outboxId: string;
  sheplatesInvoiceNumber: string;
  zohoContactId?: string;
  zohoInvoiceId?: string;
  zohoInvoiceNumber?: string;
  zohoInvoiceStatus?: string;
  zohoInvoiceUrl?: string;
  error?: string;
}> {
  if (!input.confirmed) {
    throw new ZohoSyncTransportError(
      "APPROVAL_REQUIRED",
      "Explicit Super Admin confirmation of the invoice preview is required before syncing to Zoho Books.",
      { status: 400, retryable: false },
    );
  }

  const config =
    input.config ??
    getZohoConfig({ runtimeRefreshToken: getRuntimeZohoRefreshToken() });

  if (!input.transport && (!config.syncEnabled || config.syncMode !== "live")) {
    throw new ZohoSyncTransportError(
      "LIVE_SYNC_DISABLED",
      "Set ZOHO_SYNC_ENABLED=true and ZOHO_SYNC_MODE=live in server environment before performing live invoice writes.",
      { status: 403, retryable: false },
    );
  }

  const { mapped } = await buildPhase3MappedInvoiceFromSource(
    admin,
    input.sourceTable,
    input.sourceRecordId,
  );

  // Verify org & required Contacts/Invoices permissions BEFORE starting writes
  if (!input.transport) {
    await verifyZohoInvoicePermissions({ config, fetchImpl: input.fetchImpl });
  }

  const transport = input.transport ?? createLiveZohoWriteTransport({ config, fetchImpl: input.fetchImpl });
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const orgId = config.organizationId || "UNCONFIGURED";

  // Check existing LIVE record cleanly (mock records do NOT count!)
  const existingLive = await admin
    .from("zoho_billing_sync_outbox")
    .select("*")
    .eq("idempotency_key", mapped.idempotencyKey)
    .eq("sync_mode", "live")
    .maybeSingle();

  let liveRow = existingLive.data as Record<string, unknown> | null;
  if (liveRow) {
    if (String(liveRow.sync_status || "") === "synced" && liveRow.zoho_invoice_id) {
      return {
        status: "already_synced",
        outboxId: String(liveRow.id),
        sheplatesInvoiceNumber: mapped.sheplatesInvoiceNumber,
        zohoContactId: liveRow.zoho_contact_id ? String(liveRow.zoho_contact_id) : undefined,
        zohoInvoiceId: String(liveRow.zoho_invoice_id),
        zohoInvoiceNumber: liveRow.zoho_invoice_number ? String(liveRow.zoho_invoice_number) : undefined,
        zohoInvoiceStatus: liveRow.zoho_invoice_status ? String(liveRow.zoho_invoice_status) : "draft",
        zohoInvoiceUrl: liveRow.zoho_invoice_url ? String(liveRow.zoho_invoice_url) : undefined,
      };
    }

    if (String(liveRow.sync_status || "") === "processing") {
      const startedMs = liveRow.processing_started_at
        ? new Date(String(liveRow.processing_started_at)).getTime()
        : 0;
      if (startedMs && nowMs - startedMs < 120_000) {
        throw new ZohoSyncTransportError(
          "SYNC_IN_PROGRESS",
          "Synchronization is already in progress for this invoice. Please wait before retrying.",
          { status: 409, retryable: false },
        );
      }
    }

    await admin
      .from("zoho_billing_sync_outbox")
      .update({
        payload_snapshot: mapped,
        sync_status: "processing",
        processing_started_at: nowIso,
        approved_by: input.actorUserId,
        approved_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", String(liveRow.id))
      .then(async (res) => {
        if (!res?.error || !/processing_started_at|approved_by/i.test(res.error.message || "")) return res;
        return admin
          .from("zoho_billing_sync_outbox")
          .update({ payload_snapshot: mapped, sync_status: "processing", updated_at: nowIso })
          .eq("id", String(liveRow!.id));
      });
    liveRow = { ...liveRow, payload_snapshot: mapped, sync_status: "processing" };
  } else {
    const insertPayload: Record<string, unknown> = {
      idempotency_key: mapped.idempotencyKey,
      source_table: mapped.sourceTable,
      source_record_id: mapped.sourceRecordId,
      source_order_id: null,
      transaction_type: mapped.transactionType,
      sheplates_invoice_number: mapped.sheplatesInvoiceNumber,
      sheplates_invoice_kind: mapped.sheplatesInvoiceKind,
      razorpay_payment_id: mapped.razorpayPaymentId,
      razorpay_order_id: mapped.razorpayOrderId || null,
      sheplates_entity_type: mapped.contact.entityType,
      sheplates_entity_id: mapped.contact.entityId,
      zoho_organization_id: orgId,
      currency: mapped.currency,
      gross_amount_inr: mapped.grossAmountInr,
      platform_revenue_inr: mapped.platformRevenueInr,
      vendor_payable_inr: mapped.vendorPayableInr,
      tax_amount_inr: mapped.taxAmountInr,
      gst_mode: mapped.gstMode,
      sac_hsn_code: mapped.sacHsnCode,
      payload_snapshot: mapped,
      sync_status: "processing",
      sync_mode: "live",
      ambiguous_reference: mapped.sheplatesInvoiceNumber,
      processing_started_at: nowIso,
      approved_by: input.actorUserId,
      approved_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    };

    let ins = await admin.from("zoho_billing_sync_outbox").insert(insertPayload).select("*").maybeSingle();
    if (ins.error && /processing_started_at|approved_by/i.test(ins.error.message || "")) {
      delete insertPayload.processing_started_at;
      delete insertPayload.approved_by;
      delete insertPayload.approved_at;
      ins = await admin.from("zoho_billing_sync_outbox").insert(insertPayload).select("*").maybeSingle();
    }
    if (ins.error) {
      if (ins.error.code === "23505") {
        throw new ZohoSyncTransportError(
          "DUPLICATE_OR_IN_PROGRESS",
          "A live Zoho sync record already exists or is currently running for this invoice.",
          { status: 409, retryable: false },
        );
      }
      throw ins.error;
    }
    liveRow = (ins.data as Record<string, unknown> | null) || insertPayload;
  }

  const outboxId = String(liveRow.id || "");
  const res = await syncZohoOutboxRecord(admin, liveRow, {
    transport,
    config,
    nowMs,
    skipPaymentRecord: true, // Phase 3 never creates customer payments
  });

  await admin
    .from("audit_logs")
    .insert({
      actor_id: input.actorUserId,
      action: res.status === "synced" ? "zoho_live_invoice_synced" : "zoho_live_invoice_failed",
      entity_type: mapped.sourceTable,
      entity_id: mapped.sourceRecordId,
      after_data: {
        outboxId,
        sheplatesInvoiceNumber: mapped.sheplatesInvoiceNumber,
        zohoInvoiceId: res.zohoInvoiceId || null,
        zohoInvoiceNumber: res.zohoInvoiceNumber || null,
        zohoInvoiceStatus: res.zohoInvoiceStatus || null,
        zohoContactId: res.zohoContactId || null,
        totalAmountInr: mapped.grossAmountInr,
        error: res.error || null,
      },
    })
    .then(() => null, () => null);

  return {
    status: res.status === "synced" ? "synced" : "failed",
    outboxId,
    sheplatesInvoiceNumber: mapped.sheplatesInvoiceNumber,
    zohoContactId: res.zohoContactId,
    zohoInvoiceId: res.zohoInvoiceId,
    zohoInvoiceNumber: res.zohoInvoiceNumber,
    zohoInvoiceStatus: res.zohoInvoiceStatus,
    zohoInvoiceUrl: res.zohoInvoiceUrl,
    error: res.error,
  };
}

/**
 * Loads outbox counters & recent billing sync items for Admin UI and `/api/zoho/status`.
 * Degrades cleanly to zeroed metrics if SQL migrations are not yet applied.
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
    liveSyncedCount: 0,
    mockSyncedCount: 0,
    liveFailedCount: 0,
  };

  try {
    const [pendingRes, approvalRes, syncedRes, failedRes, liveSyncedRes, mockSyncedRes, liveFailedRes, lastSyncRes] =
      await Promise.all([
        admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "pending"),
        admin
          .from("zoho_billing_sync_outbox")
          .select("id", { count: "exact", head: true })
          .eq("sync_status", "awaiting_approval"),
        admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "synced"),
        admin.from("zoho_billing_sync_outbox").select("id", { count: "exact", head: true }).eq("sync_status", "failed"),
        admin
          .from("zoho_billing_sync_outbox")
          .select("id", { count: "exact", head: true })
          .eq("sync_status", "synced")
          .eq("sync_mode", "live"),
        admin
          .from("zoho_billing_sync_outbox")
          .select("id", { count: "exact", head: true })
          .eq("sync_status", "synced")
          .eq("sync_mode", "mock"),
        admin
          .from("zoho_billing_sync_outbox")
          .select("id", { count: "exact", head: true })
          .eq("sync_status", "failed")
          .eq("sync_mode", "live"),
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
      return { metrics: emptyMetrics, records: [] };
    }

    const metrics: ZohoSyncMetricsSummary = {
      migrationApplied: true,
      lastSuccessfulSyncAt: lastSyncRes.data?.synced_at ? String(lastSyncRes.data.synced_at) : null,
      pendingCount: pendingRes.count || 0,
      awaitingApprovalCount: approvalRes.count || 0,
      syncedCount: syncedRes.count || 0,
      failedCount: failedRes.count || 0,
      liveSyncedCount: liveSyncedRes.count || 0,
      mockSyncedCount: mockSyncedRes.count || 0,
      liveFailedCount: liveFailedRes.count || 0,
    };

    if (!options.includeRecords) {
      return { metrics, records: [] };
    }

    const { data: rows } = await admin
      .from("zoho_billing_sync_outbox")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(options.limit ?? 30);

    const records = ((rows || []) as Array<Record<string, unknown>>).map(mapOutboxRowToView);
    return { metrics, records };
  } catch {
    return { metrics: emptyMetrics, records: [] };
  }
}
