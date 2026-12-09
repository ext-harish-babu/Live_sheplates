"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, RefreshCw, Search, Send, Store, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/error-message";
import { loadLiveOrderSlaAlerts, sendLiveOrderSlaVendorMessage, type LiveOrderSlaAlert } from "@/lib/supabase";

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(date);
}

function milestoneLabel(alert: LiveOrderSlaAlert) {
  const pickup = alert.fulfilmentMode !== "vendor_delivery";
  const labels: Record<string, string> = {
    accept: "Accept the order",
    prepare: "Move the order to Preparing",
    ready: pickup ? "Mark Ready for pickup" : "Mark Ready",
    dispatch: pickup ? "Record pickup handover" : "Mark Out for delivery",
    complete: pickup ? "Mark Order Completed" : "Mark Delivered",
  };
  return labels[alert.milestone] || "Order milestone";
}

function statusLabel(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function OrderSlaDashboard({ canMessageVendors = false }: { canMessageVendors?: boolean }) {
  const [alerts, setAlerts] = useState<LiveOrderSlaAlert[]>([]);
  const [total, setTotal] = useState(0);
  const [openCount, setOpenCount] = useState(0);
  const [resolvedCount, setResolvedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [page, setPage] = useState(0);
  const [vendorSearchInput, setVendorSearchInput] = useState("");
  const [vendorSearch, setVendorSearch] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState("");

  const refresh = useCallback(async () => {
    try {
      const result = await loadLiveOrderSlaAlerts({ includeHistory: showHistory, offset: page * 100, vendorSearch });
      setAlerts(result.alerts);
      setTotal(result.total);
      setOpenCount(result.openCount);
      setResolvedCount(result.resolvedCount);
      setError("");
    } catch (reason) {
      setError(errorMessage(reason, "Order SLA alerts could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [page, showHistory, vendorSearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVendorSearch(vendorSearchInput.trim());
      setPage(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [vendorSearchInput]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const visibleAlerts = alerts;
  const pageCount = Math.max(1, Math.ceil(total / 100));

  async function sendMessage(alertId: string) {
    if (!canMessageVendors) return;
    const message = (drafts[alertId] || "").trim();
    if (!message) return;
    setSending(alertId);
    setSentMessage("");
    try {
      await sendLiveOrderSlaVendorMessage({ alertId, message });
      setDrafts((current) => ({ ...current, [alertId]: "" }));
      setSentMessage("Your message was sent to the vendor in-app.");
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "The vendor message could not be sent."));
    } finally {
      setSending(null);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-black uppercase tracking-[.16em] text-[#155F65]">Vendor service levels</p>
          <h1 className="mt-1 text-2xl font-black tracking-tight text-[#202827]">Order SLA dashboard</h1>
          <p className="mt-1 max-w-2xl text-sm text-stone-600">{canMessageVendors ? "Review missed order milestones reported to Operations and follow up with vendors in-app." : "Monitor order SLA breaches reported to Operations. Super Admin handles vendor follow-up."}</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading} className="rounded-xl">
          <RefreshCw className={`mr-2 size-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </header>

      <section className="grid gap-3 sm:grid-cols-3" aria-label="SLA alert summary">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-900"><AlertTriangle className="size-4" />Open breaches</div>
          <div className="mt-2 text-3xl font-black tabular-nums text-amber-950">{openCount}</div>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-emerald-900"><CheckCircle2 className="size-4" />Resolved</div>
          <div className="mt-2 text-3xl font-black tabular-nums text-emerald-950">{resolvedCount}</div>
        </div>
        <div className="rounded-2xl border border-[#C7E3E1] bg-[#EAF4F2] p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-[#155F65]"><Clock3 className="size-4" />Automatic checks</div>
          <div className="mt-2 text-sm font-semibold text-[#155F65]">Every minute · reminders only</div>
        </div>
      </section>

      {error && <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</div>}
      {sentMessage && <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{sentMessage}</div>}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-lg font-black text-[#202827]">{showHistory ? "All SLA alerts" : "Open SLA alerts"}</h2>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 sm:w-72">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <Input
              type="search"
              value={vendorSearchInput}
              onChange={(event) => setVendorSearchInput(event.target.value)}
              placeholder="Search vendors by name..."
              aria-label="Search vendors by name"
              maxLength={100}
              className="rounded-full pl-9 pr-9"
            />
            {vendorSearchInput && (
              <button
                type="button"
                onClick={() => setVendorSearchInput("")}
                aria-label="Clear vendor search"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
          <button type="button" onClick={() => { setShowHistory((value) => !value); setPage(0); }} className="rounded-full border border-stone-200 bg-white px-4 py-2 text-sm font-bold text-[#155F65] hover:bg-[#EAF4F2]">
            {showHistory ? "Show open only" : "View history"}
          </button>
        </div>
      </div>

      {loading && !alerts.length ? (
        <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center text-sm font-medium text-stone-500">Loading order SLA alerts…</div>
      ) : visibleAlerts.length ? (
        <div className="space-y-4">
          {visibleAlerts.map((alert) => (
            <article key={alert.id} className="rounded-3xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-black text-[#202827]">{alert.orderNumber}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${alert.status === "open" ? "bg-amber-100 text-amber-900" : alert.status === "resolved" ? "bg-emerald-100 text-emerald-900" : "bg-stone-100 text-stone-600"}`}>
                      {statusLabel(alert.status)}
                    </span>
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-stone-700"><Store className="size-4 shrink-0" />{alert.vendorName}</p>
                  <p className="mt-2 text-sm font-bold text-[#155F65]">{milestoneLabel(alert)} · {statusLabel(alert.currentStatus)}</p>
                  <p className="mt-1 text-xs text-stone-500">Deadline {dateLabel(alert.deadlineAt)} · reported {dateLabel(alert.breachedAt)}</p>
                  {alert.scheduledDate && <p className="mt-1 text-xs text-stone-500">Delivery slot: {alert.scheduledDate} · {alert.scheduledSlot || "Time not set"}</p>}
                </div>
                <p className="shrink-0 rounded-xl bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-600">Order mode: {statusLabel(alert.fulfilmentMode)}</p>
              </div>

              {canMessageVendors && alert.messages.length > 0 && (
                <div className="mt-4 space-y-2 border-t border-stone-100 pt-4">
                  <h4 className="text-xs font-black uppercase tracking-wide text-stone-500">Admin follow-up history</h4>
                  {alert.messages.map((entry) => (
                    <div key={entry.id} className="rounded-2xl bg-[#F6F8F7] p-3">
                      <p className="whitespace-pre-wrap text-sm text-[#202827]">{entry.message}</p>
                      <p className="mt-1 text-[11px] font-semibold text-stone-500">{entry.senderName} · {dateLabel(entry.createdAt)}</p>
                    </div>
                  ))}
                </div>
              )}

              {canMessageVendors && alert.status === "open" && (
                <div className="mt-4 border-t border-stone-100 pt-4">
                  <label htmlFor={`sla-message-${alert.id}`} className="text-sm font-bold text-[#202827]">Send an in-app message to the vendor</label>
                  <Textarea
                    id={`sla-message-${alert.id}`}
                    value={drafts[alert.id] || ""}
                    onChange={(event) => setDrafts((current) => ({ ...current, [alert.id]: event.target.value.slice(0, 2000) }))}
                    placeholder="Write a follow-up about this missed order milestone…"
                    maxLength={2000}
                    rows={3}
                    className="mt-2 rounded-xl"
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-stone-500">{(drafts[alert.id] || "").length}/2000</span>
                    <Button type="button" onClick={() => void sendMessage(alert.id)} disabled={sending === alert.id || !(drafts[alert.id] || "").trim()} className="rounded-xl bg-[#155F65] hover:bg-[#0F4A4F]">
                      <Send className="mr-2 size-4" />{sending === alert.id ? "Sending…" : "Send to vendor"}
                    </Button>
                  </div>
                </div>
              )}
            </article>
          ))}
          {pageCount > 1 && <div className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-3">
            <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))} className="rounded-xl">Previous</Button>
            <span className="text-xs font-semibold text-stone-500">Page {page + 1} of {pageCount} · {total} alerts</span>
            <Button type="button" variant="outline" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} className="rounded-xl">Next</Button>
          </div>}
        </div>
      ) : (
        <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center">
          <CheckCircle2 className="mx-auto size-8 text-emerald-600" />
          <h3 className="mt-3 font-black text-[#202827]">
            {vendorSearch ? `No SLA alerts found for "${vendorSearch}"` : showHistory ? "No SLA alerts yet" : "No open SLA breaches"}
          </h3>
          <p className="mt-1 text-sm text-stone-500">{vendorSearch ? "Try another vendor name." : "The dashboard refreshes automatically as the minute-by-minute checks run."}</p>
        </div>
      )}
    </div>
  );
}
