"use client";

import { TwoTone } from "@/components/two-tone";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Filter,
  Inbox,
  Layers,
  MessageSquareText,
  PackageCheck,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Store,
  TimerOff,
  Truck,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/error-message";
import {
  escalateLiveOrderSlaAlert,
  loadLiveOrderSlaAlerts,
  resolveLiveOrderSlaEscalation,
  sendLiveOrderSlaVendorMessage,
  type LiveMonitoredSlaOrder,
  type LiveOrderSlaAlert,
  type LiveOrderSlaSummary,
  type OrderSlaFilterKey,
} from "@/lib/supabase";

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
  return String(value || "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function escalationStatusLabel(status: LiveOrderSlaAlert["escalationStatus"]) {
  if (status === "pending_admin_review") return "Pending Admin Review";
  if (status === "resolved") return "Resolved";
  return "Not Escalated";
}

function escalationBadgeClasses(status: LiveOrderSlaAlert["escalationStatus"]) {
  if (status === "pending_admin_review") return "bg-violet-100 text-violet-900 border border-violet-200";
  if (status === "resolved") return "bg-emerald-100 text-emerald-900 border border-emerald-200";
  return "bg-stone-100 text-stone-600 border border-stone-200";
}

const FILTER_TITLES: Record<OrderSlaFilterKey, string> = {
  open_breaches: "Open SLA alerts",
  resolved_breaches: "Resolved SLA breaches",
  all_alerts: "All SLA alerts",
  total_orders: "All monitored orders",
  within_sla: "Orders within SLA",
  delayed_prepare: "Delayed preparation alerts",
  delayed_ready: "Delayed readiness alerts",
  delayed_dispatch: "Delayed delivery alerts",
  delayed_complete: "Delayed order completion alerts",
  escalations_total: "Escalations from Operations",
  escalations_pending: "Pending Admin escalations",
  escalations_resolved: "Resolved Admin escalations",
};

const EMPTY_SUMMARY: LiveOrderSlaSummary = {
  totalOrders: 0,
  withinSla: 0,
  openBreaches: 0,
  resolvedBreaches: 0,
  delayedPreparation: 0,
  delayedReadiness: 0,
  delayedDelivery: 0,
  delayedCompletion: 0,
  escalationsSent: 0,
  pendingEscalations: 0,
  resolvedEscalations: 0,
};

export function OrderSlaDashboard({ canMessageVendors = false }: { canMessageVendors?: boolean }) {
  const [alerts, setAlerts] = useState<LiveOrderSlaAlert[]>([]);
  const [monitoredOrders, setMonitoredOrders] = useState<LiveMonitoredSlaOrder[]>([]);
  const [summary, setSummary] = useState<LiveOrderSlaSummary>(EMPTY_SUMMARY);
  const [total, setTotal] = useState(0);
  const [canEscalate, setCanEscalate] = useState(false);
  const [canResolveEscalations, setCanResolveEscalations] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeFilter, setActiveFilter] = useState<OrderSlaFilterKey>("open_breaches");
  const [page, setPage] = useState(0);

  const [vendorSearchInput, setVendorSearchInput] = useState("");
  const [vendorSearch, setVendorSearch] = useState("");
  const [orderSearchInput, setOrderSearchInput] = useState("");
  const [orderSearch, setOrderSearch] = useState("");
  const [slaStatusFilter, setSlaStatusFilter] = useState("all");
  const [escalationStatusFilter, setEscalationStatusFilter] = useState("all");
  const [milestoneFilter, setMilestoneFilter] = useState("all");
  const [fulfilmentModeFilter, setFulfilmentModeFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, string>>({});
  const [resolutionDrafts, setResolutionDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [escalating, setEscalating] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState("");

  const showHistory = activeFilter === "all_alerts";

  const refresh = useCallback(async () => {
    try {
      const result = await loadLiveOrderSlaAlerts({
        includeHistory: showHistory,
        offset: page * 100,
        vendorSearch,
        orderSearch,
        slaStatus: slaStatusFilter,
        escalationStatus: escalationStatusFilter,
        milestone: milestoneFilter,
        fulfilmentMode: fulfilmentModeFilter,
        dateFrom,
        dateTo,
        filter: activeFilter,
      });
      setAlerts(result.alerts);
      setMonitoredOrders(result.monitoredOrders);
      setSummary(result.summary);
      setTotal(result.total);
      setCanEscalate(result.canEscalate);
      setCanResolveEscalations(result.canResolveEscalations);
      setError("");
    } catch (reason) {
      setError(errorMessage(reason, "Order SLA alerts could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [
    activeFilter,
    dateFrom,
    dateTo,
    escalationStatusFilter,
    fulfilmentModeFilter,
    milestoneFilter,
    orderSearch,
    page,
    showHistory,
    slaStatusFilter,
    vendorSearch,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVendorSearch(vendorSearchInput.trim());
      setOrderSearch(orderSearchInput.trim());
      setPage(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [orderSearchInput, vendorSearchInput]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  function selectFilter(nextFilter: OrderSlaFilterKey) {
    setActiveFilter(nextFilter);
    setSlaStatusFilter("all");
    setEscalationStatusFilter("all");
    setMilestoneFilter("all");
    setPage(0);
  }

  function clearAllFilters() {
    setActiveFilter("open_breaches");
    setVendorSearchInput("");
    setVendorSearch("");
    setOrderSearchInput("");
    setOrderSearch("");
    setSlaStatusFilter("all");
    setEscalationStatusFilter("all");
    setMilestoneFilter("all");
    setFulfilmentModeFilter("all");
    setDateFrom("");
    setDateTo("");
    setPage(0);
  }

  const hasCustomFilter =
    activeFilter !== "open_breaches" ||
    Boolean(vendorSearchInput || orderSearchInput || dateFrom || dateTo) ||
    slaStatusFilter !== "all" ||
    escalationStatusFilter !== "all" ||
    milestoneFilter !== "all" ||
    fulfilmentModeFilter !== "all";

  const pageCount = Math.max(1, Math.ceil(total / 100));
  const isOrderListView = activeFilter === "total_orders" || activeFilter === "within_sla";

  async function sendMessage(alertId: string) {
    if (!canMessageVendors) return;
    const message = (drafts[alertId] || "").trim();
    if (!message) return;
    setSending(alertId);
    setSentMessage("");
    setError("");
    try {
      await sendLiveOrderSlaVendorMessage({ alertId, message });
      setDrafts((current) => ({ ...current, [alertId]: "" }));
      const notice = "Instructions sent to the vendor in-app.";
      setSentMessage(notice);
      toast.success(notice);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "The vendor message could not be sent."));
    } finally {
      setSending(null);
    }
  }

  async function submitEscalation(alertId: string) {
    if (!canEscalate) return;
    const remarks = (escalationDrafts[alertId] || "").trim();
    if (!remarks) return;
    setEscalating(alertId);
    setSentMessage("");
    setError("");
    try {
      await escalateLiveOrderSlaAlert({ alertId, remarks });
      setEscalationDrafts((current) => ({ ...current, [alertId]: "" }));
      const notice = "Escalation remarks sent to Super Admin.";
      setSentMessage(notice);
      toast.success(notice);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Escalation could not be submitted."));
    } finally {
      setEscalating(null);
    }
  }

  async function resolveEscalation(escalationId: string) {
    if (!canResolveEscalations) return;
    const resolutionNote = (resolutionDrafts[escalationId] || "").trim();
    setResolving(escalationId);
    setSentMessage("");
    setError("");
    try {
      await resolveLiveOrderSlaEscalation({ escalationId, resolutionNote: resolutionNote || undefined });
      setResolutionDrafts((current) => ({ ...current, [escalationId]: "" }));
      const notice = "Escalation marked as Resolved and Operations has been notified.";
      setSentMessage(notice);
      toast.success(notice);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Escalation could not be resolved."));
    } finally {
      setResolving(null);
    }
  }

  type SummaryCardConfig = {
    key: OrderSlaFilterKey;
    label: string;
    hint: string;
    value: number;
    icon: typeof Layers;
    tone: string;
  };

  const baseCards: SummaryCardConfig[] = [
    {
      key: "total_orders",
      label: "Total Orders",
      hint: canMessageVendors ? "Monitored across all Vendors" : "Orders under SLA monitoring",
      value: summary.totalOrders,
      icon: Layers,
      tone: "border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]",
    },
    {
      key: "within_sla",
      label: "Within SLA",
      hint: "Meeting all deadlines so far",
      value: summary.withinSla,
      icon: CheckCircle2,
      tone: "border-emerald-200 bg-emerald-50 text-emerald-900",
    },
    {
      key: "open_breaches",
      label: "Open SLA Breaches",
      hint: "Missed deadlines pending action",
      value: summary.openBreaches,
      icon: AlertTriangle,
      tone: "border-amber-200 bg-amber-50 text-amber-900",
    },
    {
      key: "resolved_breaches",
      label: "Resolved SLA Breaches",
      hint: "Missed actions later completed",
      value: summary.resolvedBreaches,
      icon: PackageCheck,
      tone: "border-teal-200 bg-teal-50 text-teal-900",
    },
  ];

  const opsDelayCards: SummaryCardConfig[] = [
    {
      key: "delayed_prepare",
      label: "Delayed Preparation",
      hint: "Orders past Preparing deadline",
      value: summary.delayedPreparation,
      icon: UtensilsCrossed,
      tone: "border-orange-200 bg-orange-50 text-orange-900",
    },
    {
      key: "delayed_ready",
      label: "Delayed Readiness",
      hint: "Orders past Ready deadline",
      value: summary.delayedReadiness,
      icon: Clock3,
      tone: "border-yellow-200 bg-yellow-50 text-yellow-900",
    },
    {
      key: "delayed_dispatch",
      label: "Delayed Delivery",
      hint: "Orders past Out for Delivery",
      value: summary.delayedDelivery,
      icon: Truck,
      tone: "border-rose-200 bg-rose-50 text-rose-900",
    },
    {
      key: "delayed_complete",
      label: "Delayed Order Completion",
      hint: "Orders past final status deadline",
      value: summary.delayedCompletion,
      icon: TimerOff,
      tone: "border-red-200 bg-red-50 text-red-900",
    },
  ];

  const escalationCards: SummaryCardConfig[] = [
    {
      key: "escalations_total",
      label: canMessageVendors ? "Escalations from Operations" : "Escalations Sent to Admin",
      hint: canMessageVendors ? "Submitted by Operations team" : "Total escalations by Operations",
      value: summary.escalationsSent,
      icon: Send,
      tone: "border-sky-200 bg-sky-50 text-sky-900",
    },
    {
      key: "escalations_pending",
      label: "Pending Escalations",
      hint: "Awaiting Admin resolution",
      value: summary.pendingEscalations,
      icon: ShieldAlert,
      tone: "border-violet-200 bg-violet-50 text-violet-900",
    },
    {
      key: "escalations_resolved",
      label: "Resolved Escalations",
      hint: "Reviewed and closed by Admin",
      value: summary.resolvedEscalations,
      icon: Inbox,
      tone: "border-emerald-200 bg-emerald-50/70 text-emerald-900",
    },
  ];

  const summaryCards = canMessageVendors
    ? [...baseCards, ...escalationCards]
    : [...baseCards, ...opsDelayCards, ...escalationCards];

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="sp-eyebrow">Vendor service levels</p>
          <h1 className="sp-title"><TwoTone text="Order SLA dashboard" /></h1>
          <p className="mt-1 max-w-2xl text-sm text-stone-600">
            {canMessageVendors
              ? "Review Operations escalations, resolve escalated cases independently of SLA breaches, and message vendors directly in-app."
              : "Monitor order SLA performance, escalate open breaches to Super Admin, and track resolution status."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden rounded-full border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-600 sm:inline-flex">
            Checks every minute · Order &amp; breach counts tracked separately
          </span>
          <Button type="button" variant="outline" onClick={() => void refresh()} disabled={loading} className="rounded-xl">
            <RefreshCw className={`mr-2 size-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </header>

      <section
        className={`grid grid-cols-2 gap-3 sm:grid-cols-3 ${canMessageVendors ? "lg:grid-cols-4" : "lg:grid-cols-4"}`}
        aria-label="SLA alert summary"
      >
        {summaryCards.map((card) => {
          const Icon = card.icon;
          const active = activeFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              aria-pressed={active}
              onClick={() => selectFilter(card.key)}
              className={`group rounded-2xl border p-3.5 text-left transition-all hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--s-cc3a1e,#174C3C)]/40 ${card.tone} ${active ? "ring-2 ring-[var(--s-cc3a1e,#174C3C)] shadow-sm" : ""}`}
            >
              <div className="flex items-start justify-between gap-2 text-xs font-bold leading-snug">
                <span>{card.label}</span>
                <Icon className="mt-0.5 size-4 shrink-0 opacity-80" />
              </div>
              <div className="mt-2 text-2xl font-black tabular-nums">{card.value}</div>
              <p className="mt-1 text-[11px] font-medium leading-snug opacity-80">{card.hint}</p>
            </button>
          );
        })}
      </section>

      {error && <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</div>}
      {sentMessage && <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{sentMessage}</div>}

      <section className="rounded-3xl border border-stone-200 bg-white p-4 shadow-sm" aria-label="Search and filter SLA records">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-black text-[var(--s-1e1f1a,#202923)]">
              {canMessageVendors && activeFilter === "escalations_total"
                ? "Escalations from Operations"
                : FILTER_TITLES[activeFilter]}
            </h2>
            {hasCustomFilter && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="rounded-full border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-bold text-stone-600 hover:bg-stone-100"
              >
                Clear filters
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => selectFilter(showHistory ? "open_breaches" : "all_alerts")}
            className="self-start rounded-full border border-stone-200 bg-white px-4 py-2 text-sm font-bold text-[var(--s-a33f27,#174C3C)] hover:bg-[var(--s-fcf1c8,#EAEAEA)] sm:self-auto"
          >
            {showHistory ? "Show open only" : "View history"}
          </button>
        </div>

        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative min-w-0">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <Input
              type="search"
              value={vendorSearchInput}
              onChange={(event) => setVendorSearchInput(event.target.value)}
              placeholder="Search vendors by name..."
              aria-label="Search vendors by name"
              maxLength={100}
              className="h-9 rounded-xl !pl-9 !pr-9"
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

          <div className="relative min-w-0">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <Input
              type="search"
              value={orderSearchInput}
              onChange={(event) => setOrderSearchInput(event.target.value)}
              placeholder="Search by Order ID..."
              aria-label="Search by Order ID"
              maxLength={100}
              className="h-9 rounded-xl !pl-9 !pr-9"
            />
            {orderSearchInput && (
              <button
                type="button"
                onClick={() => setOrderSearchInput("")}
                aria-label="Clear order search"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>

          <select
            aria-label="Filter by SLA breach status"
            value={slaStatusFilter}
            onChange={(event) => { setSlaStatusFilter(event.target.value); setPage(0); }}
            disabled={isOrderListView}
            className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-sm font-medium text-[var(--s-1e1f1a,#202923)] disabled:opacity-50"
          >
            <option value="all">SLA status: Default view</option>
            <option value="open">SLA status: Open</option>
            <option value="resolved">SLA status: Resolved</option>
            <option value="superseded">SLA status: Superseded</option>
          </select>

          <select
            aria-label="Filter by escalation status"
            value={escalationStatusFilter}
            onChange={(event) => { setEscalationStatusFilter(event.target.value); setPage(0); }}
            disabled={isOrderListView}
            className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-sm font-medium text-[var(--s-1e1f1a,#202923)] disabled:opacity-50"
          >
            <option value="all">Escalation status: All</option>
            <option value="not_escalated">Not Escalated</option>
            <option value="pending_admin_review">Pending Admin Review</option>
            <option value="resolved">Resolved</option>
          </select>

          <select
            aria-label="Filter by missed SLA milestone"
            value={milestoneFilter}
            onChange={(event) => { setMilestoneFilter(event.target.value); setPage(0); }}
            disabled={isOrderListView}
            className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-sm font-medium text-[var(--s-1e1f1a,#202923)] disabled:opacity-50"
          >
            <option value="all">Milestone: All</option>
            <option value="accept">Milestone: Accepted</option>
            <option value="prepare">Milestone: Preparing</option>
            <option value="ready">Milestone: Ready / Pick-up</option>
            <option value="dispatch">Milestone: Out for Delivery / Handover</option>
            <option value="complete">Milestone: Delivered / Order Completed</option>
          </select>

          <select
            aria-label="Filter by fulfilment method"
            value={fulfilmentModeFilter}
            onChange={(event) => { setFulfilmentModeFilter(event.target.value); setPage(0); }}
            className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-sm font-medium text-[var(--s-1e1f1a,#202923)]"
          >
            <option value="all">Fulfilment: All methods</option>
            <option value="vendor_delivery">Vendor Delivery</option>
            <option value="self_pickup">Self Pickup</option>
            <option value="third_party_delivery">Third-Party Delivery</option>
          </select>

          <div className="flex items-center gap-2">
            <Filter aria-hidden="true" className="size-4 shrink-0 text-stone-400" />
            <Input
              type="date"
              value={dateFrom}
              onChange={(event) => { setDateFrom(event.target.value); setPage(0); }}
              aria-label="From date"
              className="rounded-xl"
            />
          </div>

          <Input
            type="date"
            value={dateTo}
            onChange={(event) => { setDateTo(event.target.value); setPage(0); }}
            aria-label="To date"
            className="rounded-xl"
          />
        </div>
      </section>

      {loading && !alerts.length && !monitoredOrders.length ? (
        <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center text-sm font-medium text-stone-500">Loading order SLA alerts…</div>
      ) : isOrderListView ? (
        monitoredOrders.length ? (
          <div className="space-y-3">
            {monitoredOrders.map((order) => (
              <article key={order.id} className="rounded-3xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-black text-[var(--s-1e1f1a,#202923)]">{order.orderNumber}</h3>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${order.withinSla ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
                        {order.withinSla ? "Within SLA" : order.openBreaches > 0 ? `${order.openBreaches} open breach${order.openBreaches > 1 ? "es" : ""}` : `${order.totalBreaches} resolved breach${order.totalBreaches > 1 ? "es" : ""}`}
                      </span>
                      <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-bold text-stone-700">
                        {statusLabel(order.status)}
                      </span>
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-stone-700"><Store className="size-4 shrink-0" />{order.vendorName}</p>
                    {order.scheduledDate && (
                      <p className="mt-1 text-xs text-stone-500">Delivery slot: {order.scheduledDate} · {order.scheduledSlot}</p>
                    )}
                    {order.nextMilestone && order.nextDeadlineAt && (
                      <p className="mt-1 text-xs font-semibold text-[var(--s-a33f27,#174C3C)]">
                        Next SLA: {order.nextMilestone} by {dateLabel(order.nextDeadlineAt)}
                      </p>
                    )}
                  </div>
                  <p className="shrink-0 rounded-xl bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-600">
                    Order mode: {statusLabel(order.fulfilmentMode)}
                  </p>
                </div>
              </article>
            ))}
            {pageCount > 1 && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-3">
                <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))} className="rounded-xl">Previous</Button>
                <span className="text-xs font-semibold text-stone-500">Page {page + 1} of {pageCount} · {total} orders</span>
                <Button type="button" variant="outline" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} className="rounded-xl">Next</Button>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center">
            <CheckCircle2 className="mx-auto size-8 text-emerald-600" />
            <h3 className="mt-3 font-black text-[var(--s-1e1f1a,#202923)]">
              {vendorSearch ? `No monitored orders found for "${vendorSearch}"` : "No orders match this filter"}
            </h3>
            <p className="mt-1 text-sm text-stone-500">Monitored orders update automatically as orders progress.</p>
          </div>
        )
      ) : alerts.length ? (
        <div className="space-y-4">
          {alerts.map((alert) => {
            const escalationDraft = escalationDrafts[alert.id] || "";
            const pendingEscalation = alert.escalations.find((entry) => entry.status === "pending_admin_review");
            return (
              <article key={alert.id} className="rounded-3xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-black text-[var(--s-1e1f1a,#202923)]">{alert.orderNumber}</h3>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${alert.status === "open" ? "bg-amber-100 text-amber-900" : alert.status === "resolved" ? "bg-emerald-100 text-emerald-900" : "bg-stone-100 text-stone-600"}`}>
                        {statusLabel(alert.status)}
                      </span>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${escalationBadgeClasses(alert.escalationStatus)}`}>
                        Escalation: {escalationStatusLabel(alert.escalationStatus)}
                      </span>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${alert.status === "open" ? "bg-rose-100 text-rose-900" : "bg-stone-100 text-stone-700"}`}>
                        {alert.status === "open" ? `Overdue by ${alert.overdueLabel}` : `Breached by ${alert.overdueLabel}`}
                      </span>
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-stone-700"><Store className="size-4 shrink-0" />{alert.vendorName}</p>
                    <p className="mt-2 text-sm font-bold text-[var(--s-a33f27,#174C3C)]">
                      {milestoneLabel(alert)} · Current: {statusLabel(alert.currentStatus)} · Expected: {alert.expectedStatus}
                    </p>
                    <p className="mt-1 text-xs text-stone-500">
                      Deadline {dateLabel(alert.deadlineAt)} · reported {dateLabel(alert.breachedAt)}
                      {alert.resolvedAt ? ` · resolved ${dateLabel(alert.resolvedAt)}` : ""}
                    </p>
                    {alert.scheduledDate && (
                      <p className="mt-1 text-xs text-stone-500">Delivery slot: {alert.scheduledDate} · {alert.scheduledSlot || "Time not set"}</p>
                    )}
                  </div>
                  <p className="shrink-0 rounded-xl bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-600">Order mode: {statusLabel(alert.fulfilmentMode)}</p>
                </div>

                {(alert.escalations.length > 0 || alert.escalationMessages.length > 0) && (
                  <div className="mt-4 space-y-3 border-t border-stone-100 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wide text-stone-500">
                        <MessageSquareText className="size-3.5 text-[var(--s-a33f27,#174C3C)]" />
                        Operations–Admin Escalation History
                      </h4>
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${escalationBadgeClasses(alert.escalationStatus)}`}>
                        {escalationStatusLabel(alert.escalationStatus)}
                      </span>
                    </div>

                    {alert.escalations.map((esc) => (
                      <div key={esc.id} className="rounded-2xl border border-stone-200/80 bg-[var(--s-f3ebda,#EAEAEA)] p-3 text-xs text-stone-600">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-[var(--s-1e1f1a,#202923)]">
                            Sender: {esc.senderName} · {dateLabel(esc.createdAt)}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${esc.status === "pending_admin_review" ? "bg-violet-100 text-violet-900" : "bg-emerald-100 text-emerald-900"}`}>
                            {esc.status === "pending_admin_review" ? "Pending Admin Review" : "Resolved"}
                          </span>
                        </div>
                        <div className="mt-2 grid gap-1 text-[11px] text-stone-600 sm:grid-cols-2">
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">Order ID:</b> {esc.orderNumber} ({esc.orderId.slice(0, 8)})</p>
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">Vendor:</b> {esc.vendorName}</p>
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">Current order status:</b> {statusLabel(esc.currentOrderStatus)}</p>
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">Expected order status:</b> {esc.expectedOrderStatus}</p>
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">SLA deadline:</b> {dateLabel(esc.slaDeadlineAt)}</p>
                          <p><b className="text-[var(--s-1e1f1a,#202923)]">Overdue duration:</b> {alert.overdueLabel}</p>
                        </div>
                        <p className="mt-1.5 text-[11px] text-stone-600"><b className="text-[var(--s-1e1f1a,#202923)]">SLA breach details:</b> {esc.slaBreachDetails}</p>
                        <p className="mt-1 rounded-xl bg-white/80 p-2 text-xs text-[var(--s-1e1f1a,#202923)]">
                          <b className="text-[var(--s-a33f27,#174C3C)]">Operations remarks:</b> {esc.remarks}
                        </p>
                        {esc.resolvedAt && (
                          <p className="mt-1.5 text-[11px] font-semibold text-emerald-800">
                            Resolved by {esc.resolvedByName || "Super Admin"} · {dateLabel(esc.resolvedAt)}
                            {esc.resolutionNote ? ` — "${esc.resolutionNote}"` : ""}
                          </p>
                        )}
                      </div>
                    ))}

                    {alert.escalationMessages.length > 0 && (
                      <div className="space-y-2">
                        {alert.escalationMessages.map((entry) => (
                          <div key={entry.id} className={`rounded-2xl p-3 ${entry.senderRole === "admin" ? "border border-emerald-200/70 bg-emerald-50/50" : "bg-[var(--s-f3ebda,#EAEAEA)]"}`}>
                            <p className="whitespace-pre-wrap text-sm text-[var(--s-1e1f1a,#202923)]">{entry.message}</p>
                            <p className="mt-1 text-[11px] font-semibold text-stone-500">
                              {entry.senderRole === "admin" ? "Super Admin" : "Operations"} · {entry.senderName} · {dateLabel(entry.createdAt)}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {canResolveEscalations && pendingEscalation && (
                      <div className="rounded-2xl border border-violet-200 bg-violet-50/50 p-3">
                        <label htmlFor={`resolve-esc-${pendingEscalation.id}`} className="text-xs font-bold text-[var(--s-1e1f1a,#202923)]">
                          Admin escalation resolution (independent of SLA breach status)
                        </label>
                        <Textarea
                          id={`resolve-esc-${pendingEscalation.id}`}
                          value={resolutionDrafts[pendingEscalation.id] || ""}
                          onChange={(event) => setResolutionDrafts((current) => ({ ...current, [pendingEscalation.id]: event.target.value.slice(0, 2000) }))}
                          placeholder="Enter Admin resolution remarks..."
                          maxLength={2000}
                          rows={2}
                          className="mt-2 rounded-xl bg-white"
                        />
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-stone-500">{(resolutionDrafts[pendingEscalation.id] || "").length}/2000</span>
                          <Button
                            type="button"
                            onClick={() => void resolveEscalation(pendingEscalation.id)}
                            disabled={resolving === pendingEscalation.id}
                            className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] hover:bg-[var(--s-a8301a,#174C3C)]"
                          >
                            <CheckCircle2 className="mr-2 size-4" />
                            {resolving === pendingEscalation.id ? "Resolving…" : "Mark Escalation as Resolved"}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!canMessageVendors && canEscalate && alert.status === "open" && (
                  <div className="mt-4 border-t border-stone-100 pt-4">
                    <label htmlFor={`sla-escalation-${alert.id}`} className="text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                      Escalate to Super Admin
                    </label>
                    <Textarea
                      id={`sla-escalation-${alert.id}`}
                      value={escalationDraft}
                      onChange={(event) => setEscalationDrafts((current) => ({ ...current, [alert.id]: event.target.value.slice(0, 2000) }))}
                      placeholder="Enter escalation remarks to Admin..."
                      maxLength={2000}
                      rows={3}
                      className="mt-2 rounded-xl"
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-stone-500">{escalationDraft.length}/2000</span>
                      <Button
                        type="button"
                        onClick={() => void submitEscalation(alert.id)}
                        disabled={escalating === alert.id || !escalationDraft.trim()}
                        className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] hover:bg-[var(--s-a8301a,#174C3C)]"
                      >
                        <Send className="mr-2 size-4" />
                        {escalating === alert.id ? "Sending…" : "Send to Admin"}
                      </Button>
                    </div>
                  </div>
                )}

                {canMessageVendors && alert.messages.length > 0 && (
                  <div className="mt-4 space-y-2 border-t border-stone-100 pt-4">
                    <h4 className="text-xs font-black uppercase tracking-wide text-stone-500">Admin-to-Vendor communication history</h4>
                    {alert.messages.map((entry) => (
                      <div key={entry.id} className="rounded-2xl bg-[var(--s-f3ebda,#EAEAEA)] p-3">
                        <p className="whitespace-pre-wrap text-sm text-[var(--s-1e1f1a,#202923)]">{entry.message}</p>
                        <p className="mt-1 text-[11px] font-semibold text-stone-500">{entry.senderName} · {dateLabel(entry.createdAt)}</p>
                      </div>
                    ))}
                  </div>
                )}

                {canMessageVendors && alert.status === "open" && (
                  <div className="mt-4 border-t border-stone-100 pt-4">
                    <label htmlFor={`sla-message-${alert.id}`} className="text-sm font-bold text-[var(--s-1e1f1a,#202923)]">Send an in-app message to the vendor</label>
                    <Textarea
                      id={`sla-message-${alert.id}`}
                      value={drafts[alert.id] || ""}
                      onChange={(event) => setDrafts((current) => ({ ...current, [alert.id]: event.target.value.slice(0, 2000) }))}
                      placeholder="Enter instructions or corrective action remarks to Vendor..."
                      maxLength={2000}
                      rows={3}
                      className="mt-2 rounded-xl"
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-stone-500">{(drafts[alert.id] || "").length}/2000</span>
                      <Button type="button" onClick={() => void sendMessage(alert.id)} disabled={sending === alert.id || !(drafts[alert.id] || "").trim()} className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] hover:bg-[var(--s-a8301a,#174C3C)]">
                        <Send className="mr-2 size-4" />{sending === alert.id ? "Sending…" : "Send to Vendor"}
                      </Button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
          {pageCount > 1 && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-3">
              <Button type="button" variant="outline" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))} className="rounded-xl">Previous</Button>
              <span className="text-xs font-semibold text-stone-500">Page {page + 1} of {pageCount} · {total} alerts</span>
              <Button type="button" variant="outline" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))} className="rounded-xl">Next</Button>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-3xl border border-stone-200 bg-white p-8 text-center">
          <CheckCircle2 className="mx-auto size-8 text-emerald-600" />
          <h3 className="mt-3 font-black text-[var(--s-1e1f1a,#202923)]">
            {vendorSearch ? `No SLA alerts found for "${vendorSearch}"` : activeFilter === "open_breaches" ? "No open SLA breaches" : "No SLA alerts match this filter"}
          </h3>
          <p className="mt-1 text-sm text-stone-500">{vendorSearch ? "Try another vendor name." : "The dashboard refreshes automatically as the minute-by-minute checks run."}</p>
        </div>
      )}
    </div>
  );
}
