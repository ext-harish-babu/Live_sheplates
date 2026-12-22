"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Wordmark } from "@/components/brand";

import { formatPaymentLinkExpiryIst } from "@/lib/payment-link-expiry";

type P0PaySummary = {
  vendorId: string;
  vendorName: string;
  locality: string;
  maskedEmail: string;
  verificationStatus: string;
  operationalStatus: string;
  cancelled: boolean;
  paymentStatus: "awaiting_payment" | "payment_link_sent" | "paid" | "failed";
  planCode: string;
  baseAmountInr: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  paymentReference: string;
  paymentLinkId: string | null;
  paymentLinkUrl: string | null;
  razorpayPaymentId: string | null;
  paidAt: string | null;
  failureReason: string | null;
  expiresAt: string | null;
  paymentLinkStatus?: string;
  isExpired?: boolean;
  testMode: boolean;
};

function P0PayContent() {
  const searchParams = useSearchParams();
  const vendorId = searchParams.get("vendorId") || "";
  const paymentRef = searchParams.get("paymentRef") || searchParams.get("razorpay_payment_link_reference_id") || "";
  const [summary, setSummary] = useState<P0PaySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadSummary = useCallback(async () => {
    if (!vendorId || !paymentRef) {
      setError("Invalid or incomplete Taster Vendor payment link. Please request a fresh link from Operations.");
      setLoading(false);
      return;
    }
    setError("");
    try {
      const qs = window.location.search || `?vendorId=${encodeURIComponent(vendorId)}&paymentRef=${encodeURIComponent(paymentRef)}`;
      const res = await fetch(`/api/p0/payment-status${qs}`, { cache: "no-store" });
      const json = (await res.json()) as { summary?: P0PaySummary; error?: string };
      if (!res.ok || !json.summary) {
        throw new Error(json.error || "Unable to load Taster Vendor payment details.");
      }
      setSummary(json.summary);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load Taster Vendor payment details.");
    } finally {
      setLoading(false);
    }
  }, [paymentRef, vendorId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  async function syncPayment() {
    if (!vendorId || !paymentRef) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/p0/payment-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", vendorId, paymentRef }),
      });
      const json = (await res.json()) as { summary?: P0PaySummary; error?: string };
      if (!res.ok || !json.summary) throw new Error(json.error || "Could not refresh payment status.");
      setSummary(json.summary);
      if (json.summary.paymentStatus === "paid") {
        setNotice("Payment confirmed! Operations has been notified and will activate your listing shortly.");
      } else {
        setNotice("Payment status refreshed.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not refresh payment status.");
    } finally {
      setBusy(false);
    }
  }

  async function completeSimulatedPayment() {
    if (!vendorId || !paymentRef) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/p0/payment-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_simulated", vendorId, paymentRef }),
      });
      const json = (await res.json()) as { summary?: P0PaySummary; error?: string };
      if (!res.ok || !json.summary) throw new Error(json.error || "Could not confirm test payment.");
      setSummary(json.summary);
      setNotice("Test payment confirmed! Operations has been notified for final vendor activation.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not confirm test payment.");
    } finally {
      setBusy(false);
    }
  }

  const isExternalRzpUrl =
    Boolean(summary?.paymentLinkUrl) && !String(summary?.paymentLinkId || "").startsWith("plink_sim_");

  return (
    <main className="min-h-screen bg-[#FAF8F5] px-4 py-10 text-[#202827]">
      <div className="mx-auto max-w-xl space-y-6">
        <div className="flex items-center justify-between">
          <Wordmark />
          <Link href="/" className="text-xs font-bold text-[#155F65] hover:underline">
            Back to Sheplates
          </Link>
        </div>

        <section className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-sm sm:p-8">
          <p className="text-xs font-bold uppercase tracking-wider text-[#155F65]">
            Taster Vendor Listing Fee
          </p>
          <h1 className="mt-1 text-2xl font-bold text-[#202827]">
            Complete your Sheplates Taster payment
          </h1>

          {loading ? (
            <p className="mt-6 text-sm text-stone-500">Loading payment summary…</p>
          ) : error ? (
            <div className="mt-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
              {error}
            </div>
          ) : summary ? (
            <div className="mt-6 space-y-5">
              {notice && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
                  {notice}
                </div>
              )}

              <div className="rounded-2xl bg-[#EEF2F2] p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-base font-bold text-[#202827]">{summary.vendorName}</p>
                    <p className="text-xs text-stone-600">
                      {summary.locality} · {summary.maskedEmail}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${
                      summary.paymentStatus === "paid"
                        ? "bg-[#eaf5ec] text-[#21683b]"
                        : summary.isExpired
                          ? "bg-[#fdecef] text-[#b42332]"
                          : summary.paymentStatus === "failed"
                            ? "bg-[#fdecef] text-[#b42332]"
                            : "bg-[#FFF4CF] text-[#795900]"
                    }`}
                  >
                    {summary.paymentStatus === "paid"
                      ? "Paid"
                      : summary.isExpired
                        ? "Expired"
                        : summary.paymentStatus === "payment_link_sent"
                          ? "Payment Link Sent"
                          : summary.paymentStatus === "failed"
                            ? "Payment Failed"
                            : "Awaiting Payment"}
                  </span>
                </div>

                <dl className="mt-4 space-y-1.5 border-t border-stone-200 pt-3 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-stone-600">Reference</dt>
                    <dd className="font-mono font-semibold">{summary.paymentReference}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-stone-600">Plan / Listing Tier</dt>
                    <dd className="font-semibold capitalize">{summary.planCode}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-stone-600">Base Fee</dt>
                    <dd>₹{summary.baseAmountInr.toFixed(2)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-stone-600">GST ({summary.gstPercent}%)</dt>
                    <dd>₹{summary.gstAmountInr.toFixed(2)}</dd>
                  </div>
                  {summary.expiresAt && summary.paymentStatus !== "paid" && (
                    <div className="flex justify-between">
                      <dt className="text-stone-600">{summary.isExpired ? "Expired at" : "Valid until"}</dt>
                      <dd className={`font-semibold ${summary.isExpired ? "text-[#b42332]" : ""}`}>
                        {formatPaymentLinkExpiryIst(summary.expiresAt)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-stone-200 pt-1.5 text-sm font-bold text-[#202827]">
                    <dt>Total Payable</dt>
                    <dd>₹{summary.totalAmountInr.toFixed(2)}</dd>
                  </div>
                </dl>
              </div>

              {summary.paymentStatus === "paid" ? (
                <div className="rounded-2xl border border-emerald-200 bg-[#eaf5ec] p-4 text-sm text-[#21683b]">
                  <p className="font-bold">Payment Confirmed</p>
                  <p className="mt-1 text-xs">
                    {summary.operationalStatus === "active"
                      ? "Your Taster vendor listing is now active on the Sheplates Customer Marketplace."
                      : "Your payment is confirmed. Operations has been notified and will activate your listing shortly."}
                  </p>
                  {summary.razorpayPaymentId && (
                    <p className="mt-2 font-mono text-[11px]">
                      Transaction ID: {summary.razorpayPaymentId}
                    </p>
                  )}
                </div>
              ) : summary.isExpired ? (
                <div className="space-y-3">
                  <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                    <p className="font-bold">Payment Link Expired</p>
                    <p className="mt-1 text-xs">
                      This payment link expired after 48 hours{summary.expiresAt ? ` (${formatPaymentLinkExpiryIst(summary.expiresAt)})` : ""}. Please contact Operations to generate and send a new payment link.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void syncPayment()}
                    className="inline-flex h-10 w-full items-center justify-center rounded-full border border-stone-300 bg-white px-4 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                  >
                    {busy ? "Checking…" : "Refresh payment status"}
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {summary.failureReason && (
                    <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                      Previous payment attempt: {summary.failureReason}
                    </p>
                  )}
                  {isExternalRzpUrl && summary.paymentLinkUrl ? (
                    <a
                      href={summary.paymentLinkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-12 w-full items-center justify-center rounded-full bg-[#155F65] px-5 text-sm font-bold text-white transition hover:bg-[#0F4A4F]"
                    >
                      Pay ₹{summary.totalAmountInr.toFixed(2)} via Razorpay
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || summary.cancelled}
                      onClick={() => void completeSimulatedPayment()}
                      className="inline-flex h-12 w-full items-center justify-center rounded-full bg-[#155F65] px-5 text-sm font-bold text-white transition hover:bg-[#0F4A4F] disabled:opacity-50"
                    >
                      {busy
                        ? "Confirming payment…"
                        : `Complete Test Payment (₹${summary.totalAmountInr.toFixed(2)})`}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void syncPayment()}
                    className="inline-flex h-10 w-full items-center justify-center rounded-full border border-stone-300 bg-white px-4 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                  >
                    {busy ? "Checking…" : "Refresh payment status"}
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}

export default function P0PayPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-stone-500">Loading payment page…</div>}>
      <P0PayContent />
    </Suspense>
  );
}
