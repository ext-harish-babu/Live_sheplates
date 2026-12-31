"use client";
// Live RFQ screens (Supabase mode): the customer's "My quotations", the Crown vendor's
// "Quote opportunities", and operations' RFQ desk. Demo mode keeps the original local screens.
// Every rule (who is invited, who may quote, who may accept) is enforced by the database.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "@/lib/error-message";
import { BadgeCheck, Check, ClipboardCheck, RefreshCcw, Upload, WalletCards } from "@/components/icons";
import { toast } from "sonner";
import type * as React from "react";
import { DesignIcon } from "@/components/customer-v2/design-icon";
import { Button } from "@/components/ui/button";
import { acceptQuote, loadCustomerQuoteItems, loadCustomerRfqs, loadOpsRfqs, loadVendorRfqs, rfqIsOpen, rfqStatusLabel, submitQuote, uploadCustomerRfqDocument, type CustomerRfq, type RfqQuoteItem, type VendorRfq } from "@/lib/rfq";

const money = (v: number) => {
  const safe = Number.isFinite(v) ? v : 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
};
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const chip = (status: string) => status === "awarded" || status === "selected" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : status === "quotes_received" || status === "submitted" ? "border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]" : status === "not_selected" || status === "closed" ? "border-stone-200 bg-stone-50 text-stone-500" : "border-amber-200 bg-amber-50 text-amber-800";
const Chip = ({ status, label }: { status: string; label?: string }) => <span className={`inline-flex shrink-0 rounded-full border px-3 py-1 text-[11px] font-black ${chip(status)}`}>{label || rfqStatusLabel(status)}</span>;

function useLoader<T>(load: () => Promise<T>, pollMs = 15_000) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  const run = useCallback(async () => { setBusy(true); try { setData(await loadRef.current()); setError(""); } catch (e) { setError(errorMessage(e, "Could not load")); } finally { setBusy(false); } }, []);
  useEffect(() => {
    const initial = window.setTimeout(() => void run(), 0);
    const interval = window.setInterval(() => void run(), pollMs);
    return () => { window.clearTimeout(initial); window.clearInterval(interval); };
  }, [run, pollMs]);
  return { data, error, busy, reload: run };
}

/* ---------------------------------------------------------------- customer */

export function LiveCustomerRfqs({ onCreateNew, toggle }: { onCreateNew?: () => void; toggle?: React.ReactNode } = {}) {
  const { data, error, busy, reload } = useLoader(loadCustomerRfqs);
  const [confirm, setConfirm] = useState(""); const [accepting, setAccepting] = useState("");
  const [uploading, setUploading] = useState("");
  const [expandedQuotes, setExpandedQuotes] = useState<Record<string, boolean>>({});
  const [quoteItemsMap, setQuoteItemsMap] = useState<Record<string, { loading: boolean; error: string; items: RfqQuoteItem[] | null }>>({});
  const fetchQuoteItems = useCallback(async (quoteId: string, force = false) => {
    setQuoteItemsMap((prev) => {
      const current = prev[quoteId];
      if (!force && current && (current.loading || current.items !== null)) return prev;
      return { ...prev, [quoteId]: { loading: true, error: "", items: current?.items ?? null } };
    });
    try {
      const items = await loadCustomerQuoteItems(quoteId);
      setQuoteItemsMap((prev) => ({ ...prev, [quoteId]: { loading: false, error: "", items } }));
    } catch (e) {
      setQuoteItemsMap((prev) => ({
        ...prev,
        [quoteId]: { loading: false, error: errorMessage(e, "Could not load quoted items"), items: prev[quoteId]?.items ?? null },
      }));
    }
  }, []);
  const toggleQuoteItems = useCallback((quoteId: string) => {
    setExpandedQuotes((prev) => {
      const nextOpen = !prev[quoteId];
      if (nextOpen) void fetchQuoteItems(quoteId);
      return { ...prev, [quoteId]: nextOpen };
    });
  }, [fetchQuoteItems]);
  const handleManualRefresh = useCallback(async () => {
    await reload();
    const openQuoteIds = Object.keys(expandedQuotes).filter((id) => expandedQuotes[id]);
    await Promise.all(openQuoteIds.map((id) => fetchQuoteItems(id, true)));
  }, [reload, expandedQuotes, fetchQuoteItems]);
  async function uploadDocuments(requirementId: string, files: FileList | null) {
    if (!files?.length) return;
    const selected = Array.from(files);
    const emptyFile = selected.find((f) => f.size <= 0 || /^blank[._-]/i.test(f.name));
    if (emptyFile) {
      toast.error(`"${emptyFile.name}" is empty (0 bytes). Please upload a valid document.`);
      return;
    }
    setUploading(requirementId);
    let uploaded = 0;
    try {
      for (const file of selected) {
        await uploadCustomerRfqDocument(requirementId, file);
        uploaded += 1;
      }
      toast.success(`${uploaded} document${uploaded === 1 ? "" : "s"} attached to your requirement.`);
    } catch (e) {
      toast.error(uploaded ? `${uploaded} document${uploaded === 1 ? "" : "s"} uploaded. ${errorMessage(e, "The next document could not be uploaded.")}` : errorMessage(e, "The document could not be uploaded"));
    } finally {
      setUploading("");
      await reload();
    }
  }
  async function accept(quoteId: string) {
    setAccepting(quoteId);
    try { const order = await acceptQuote(quoteId); toast.success(`Quotation accepted. Order ${order.orderNumber} created for ${money(order.total)}`); setConfirm(""); await reload(); }
    catch (e) { toast.error(errorMessage(e, "The quotation could not be accepted")); await reload(); }
    finally { setAccepting(""); }
  }
  const list = data || [];
  const [filter, setFilter] = useState<"all" | "quoted" | "waiting">("all");
  const [term, setTerm] = useState("");
  const [openId, setOpenId] = useState<string | null | undefined>(undefined);
  const defaultOpen = list.find((r) => r.quotes.length > 0)?.id ?? null;
  const expanded = openId === undefined ? defaultOpen : openId;
  const activeCount = list.filter((r) => !["awarded", "closed"].includes(r.status)).length;
  const invitedTotal = list.reduce((n, r) => n + r.invited, 0);
  const quotedTotal = list.reduce((n, r) => n + r.quotes.length, 0);
  const waitingTotal = list.reduce((n, r) => n + Math.max(0, r.invited - r.quotes.length), 0);
  const shown = list.filter((r) => (filter === "all" || (filter === "quoted" ? r.quotes.length > 0 : r.quotes.length === 0)) && (!term.trim() || `${r.title} ${r.id}`.toLowerCase().includes(term.trim().toLowerCase())));
  const statusText = (r: CustomerRfq) => r.status === "awarded" ? "Awarded" : r.status === "closed" ? "Closed" : r.quotes.length > 0 ? "Quotes received" : "Waiting for Quotes";
  return <div className="rq">
    <header className="rq-head"><p className="rq-eyebrow">RFP / RFQ TRACKING</p><h1>Vendor participation &amp; quotations</h1>
      <p>Track invited vendors, compare sealed offers, and choose the best partner for each grocery requirement.</p></header>
    <div className="rq-stats">
      {[["active-request", activeCount, "Active Requests"], ["invited-vendors", invitedTotal, "Vendors Invited"], ["quotes-received", quotedTotal, "Quotes Received"], ["waiting-responses", waitingTotal, "Awaiting Response"]].map(([icon, n, label]) => <div key={String(label)} className="rq-stat"><DesignIcon name={String(icon)} className="rq-stat-ico" /><div><b>{n}</b><span>{label}</span></div></div>)}
    </div>
    <div className="rq-bar">
      <div className="rq-filters" role="tablist" aria-label="Filter requests">{([["all", "All requests"], ["quoted", "Quotes received"], ["waiting", "Awaiting"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={filter === key} onClick={() => setFilter(key)}>{label}</button>)}</div>
      <label className="rq-search"><DesignIcon name="search" className="rq-search-ico" /><input type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search" aria-label="Search requests" /></label>
      <div className="rq-bar-end">{toggle}<Button variant="outline" onClick={() => void handleManualRefresh()} disabled={busy} className="rq-refresh"><RefreshCcw className={busy ? "animate-spin" : ""} />Refresh</Button></div>
    </div>
    {error && <p role="alert" className="rq-error">{error}</p>}
    {data && !data.length && <div className="rq-empty"><ClipboardCheck className="mx-auto size-8 text-[var(--s-a33f27,#174C3C)]" /><h3>No monthly requirements yet</h3><p>Create and publish a monthly requirement here to invite eligible local Crown vendors.</p>{onCreateNew && <Button type="button" onClick={onCreateNew} className="rq-cta">Create monthly requirement</Button>}</div>}
    {data && data.length > 0 && !shown.length && <div className="rq-empty"><h3>No requests match</h3><p>Try a different filter or search.</p></div>}
    {shown.map((r: CustomerRfq) => { const isOpen = expanded === r.id; return <section key={r.id} data-testid="rfq-card" aria-label={r.title} className="rq-card">
      <div className="rq-card-head">
        <span className="rq-avatar"><DesignIcon name="user1" className="rq-avatar-ico" /></span>
        <div className="rq-title"><h3>{r.title}<span className="rq-id">RFQ-{r.id.slice(0, 4).toUpperCase()}</span></h3>
          <p><span><DesignIcon name="schedule-calendar" className="rq-ico" />Closes {day(r.quoteDeadline)}</span><span><DesignIcon name="clock" className="rq-ico" />Delivery {day(r.deliveryDate)}</span><span>{r.locality}</span></p></div>
        <span className={`rq-pill${r.quotes.length > 0 ? " on" : ""}`}>{statusText(r)}</span>
        <button type="button" className="rq-toggle-btn" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} ${r.title}`} onClick={() => setOpenId(isOpen ? null : r.id)}><img src={isOpen ? "/design/icons/collaps-quote.svg" : "/design/icons/expand-quote.svg"} alt="" className="rq-chev" /></button>
      </div>
      {isOpen && <>
        <div className="rq-detail">
          <div className="rq-counts"><div><b data-testid="rfq-invited">{r.invited}</b><span>Invited</span></div><div><b data-testid="rfq-quoted">{r.quotes.length}</b><span>Quoted</span></div><div><b>{Math.max(0, r.invited - r.quotes.length)}</b><span>Awaiting</span></div></div>
          <ul className="rq-items">{r.items.map((i) => <li key={i.id}>{i.name} <i>· {i.quantity} {i.unit}</i></li>)}</ul>
        </div>
        {r.invited === 0 && r.status === "quoting" && <p className="rq-note">No Crown vendor covers your address yet. Your RFQ stays open in case one joins before it closes.</p>}
        <div className="rq-lower">
          <div className="rq-docs">
            <h4><DesignIcon name="attachment" className="rq-ico" />Supporting documents</h4><p>Attach specifications or brand preferences. Max 20 MB per file.</p>
            <label className={`rq-upload${uploading === r.id ? " busy" : ""}`}>
              <input aria-label={`Upload documents for ${r.title}`} type="file" multiple disabled={uploading === r.id} className="sr-only" onChange={(event) => { void uploadDocuments(r.id, event.target.files); event.currentTarget.value = ""; }} />
              <DesignIcon name="upload" className="rq-ico" />{uploading === r.id ? "Uploading…" : "Upload documents"}
            </label>
            {r.documents.length > 0 && <ul>{r.documents.map((document) => <li key={document.id}><a href={document.url} target="_blank" rel="noopener noreferrer">{document.fileName}</a></li>)}</ul>}
          </div>
          <div className="rq-quotes">
            {r.order && <p className="rq-order" data-testid="rfq-order"><BadgeCheck className="mr-1.5 inline size-4" />Order {r.order.number} · {money(r.order.total)} · payment pending. Find it under Orders.</p>}
            {r.quotes.length === 0 && !r.order && <p className="rq-wait">No vendor has quoted yet. Responses stay open until {day(r.quoteDeadline)}.</p>}
            {r.quotes.map((q) => {
              const isItemsOpen = Boolean(expandedQuotes[q.id]);
              const qState = quoteItemsMap[q.id];
              const qItems = qState?.items || [];
              const itemsSubtotal = qItems.reduce((sum, item) => sum + (item.available ? item.lineTotal : 0), 0);
              return <div key={q.id} data-testid="quote-card" className={`rq-quote${q.id === r.awardedQuoteId ? " won" : ""}`}>
                <span className="rq-avatar sm">{q.vendorName.slice(0, 2)}</span>
                <div className="rq-quote-main">
                  <h4>{q.vendorName}</h4>
                  <p>Covers {q.coveragePercent}% of your list · Delivery {q.deliveryFee ? money(q.deliveryFee) : "free"} · Valid until {q.validUntil ? day(q.validUntil) : "closing"}</p>
                  <button
                    type="button"
                    data-testid="toggle-quote-items"
                    aria-expanded={isItemsOpen}
                    onClick={() => toggleQuoteItems(q.id)}
                    className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-[#DDE4DD] bg-[#F6F8F6] px-2.5 py-1 text-[11px] font-semibold text-[#174C3C] transition hover:bg-[#E8EDE8]"
                  >
                    {isItemsOpen ? "Hide products & prices" : "View products & prices"}
                  </button>
                </div>
                {q.status !== "submitted" ? <Chip status={q.status} label={q.status === "selected" ? "Selected" : "Not selected"} /> : <span className="rq-verified"><DesignIcon name="tick" className="rq-ico" />Verified vendor</span>}
                <div className="rq-quote-total"><span>Total quote</span><b data-testid="quote-total">{money(q.total)}</b></div>
                {r.status !== "awarded" && q.status === "submitted" && (confirm === q.id
                  ? <div className="rq-confirm"><Button disabled={accepting === q.id} onClick={() => void accept(q.id)} className="rq-cta"><Check />Yes, create the order</Button><Button variant="outline" onClick={() => setConfirm("")} className="rq-refresh">Cancel</Button></div>
                  : <Button onClick={() => { setConfirm(q.id); setExpandedQuotes((prev) => ({ ...prev, [q.id]: true })); void fetchQuoteItems(q.id); }} className="rq-cta">Review &amp; Accept</Button>)}
                {isItemsOpen && (
                  <div data-testid="quote-items-panel" className="w-full basis-full rounded-2xl border border-[#E8EDE8] bg-[#F9FBF9] p-3.5 text-xs">
                    {qState?.loading && !qState.items ? (
                      <p className="py-2 text-center text-[#69756E]">Loading quoted products &amp; prices…</p>
                    ) : qState?.error && !qState.items ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-rose-700">
                        <span>{qState.error}</span>
                        <button type="button" onClick={() => void fetchQuoteItems(q.id, true)} className="font-semibold underline">Retry</button>
                      </div>
                    ) : qItems.length === 0 ? (
                      <p className="py-2 text-center text-[#69756E]">No product line items were found for this quotation.</p>
                    ) : (
                      <>
                        <div className="overflow-x-auto rounded-xl border border-[#E8EDE8] bg-white">
                          <table className="w-full min-w-[380px] text-left text-xs">
                            <thead className="border-b border-[#E8EDE8] bg-[#F6F8F6] text-[10px] font-bold uppercase tracking-wider text-[#69756E]">
                              <tr>
                                <th className="px-3 py-2">Product</th>
                                <th className="px-3 py-2 text-right">Qty</th>
                                <th className="px-3 py-2 text-right">Unit price</th>
                                <th className="px-3 py-2 text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#EEF2EE]">
                              {qItems.map((item) => (
                                <tr key={item.id} className={item.available ? "text-[#202923]" : "bg-stone-50/70 text-[#828181]"}>
                                  <td className="px-3 py-2 font-medium">
                                    <span>{item.productName}</span>
                                    {item.offeredBrand && <span className="ml-1.5 text-[11px] font-normal text-[#69756E]">({item.offeredBrand})</span>}
                                    {!item.available && (
                                      <span className="ml-2 inline-flex rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600">
                                        Not available
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{item.quantity} {item.unit}</td>
                                  <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{item.available ? money(item.unitPrice) : "—"}</td>
                                  <td className="px-3 py-2 text-right font-semibold tabular-nums whitespace-nowrap">{item.available ? money(item.lineTotal) : "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-x-5 gap-y-1 text-[11px] text-[#69756E]">
                          <span>Items subtotal: <b className="tabular-nums text-[#202923]">{money(itemsSubtotal)}</b></span>
                          <span>Delivery: <b className="tabular-nums text-[#202923]">{q.deliveryFee > 0 ? money(q.deliveryFee) : "Free"}</b></span>
                          {q.taxAmount && q.taxAmount > 0 ? (
                            <span>Tax: <b className="tabular-nums text-[#202923]">{money(q.taxAmount)}</b></span>
                          ) : null}
                          <span>Total quote: <b className="tabular-nums text-[#174C3C]">{money(q.total)}</b></span>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>;
            })}
          </div>
        </div>
      </>}
    </section>; })}
  </div>;
}

/* ---------------------------------------------------------------- vendor */

type VendorLite = { id: string; businessName: string; plan: string; verification: string; operational: string };

function QuoteForm({ rfq, onSent }: { rfq: VendorRfq; onSent: () => void }) {
  const prior = rfq.myQuote;
  const [price, setPrice] = useState<Record<string, string>>(() => Object.fromEntries(rfq.items.map((i) => [i.id, prior?.lines[i.id]?.unitPrice ? String(prior.lines[i.id].unitPrice) : ""])));
  const [off, setOff] = useState<Record<string, boolean>>(() => Object.fromEntries(rfq.items.map((i) => [i.id, prior ? prior.lines[i.id] ? !prior.lines[i.id].available : true : false])));
  const [fee, setFee] = useState(prior ? String(prior.deliveryFee || "") : ""); const [busy, setBusy] = useState(false);
  const total = useMemo(() => rfq.items.reduce((sum, i) => sum + (off[i.id] ? 0 : Number(price[i.id] || 0) * i.quantity), 0), [rfq.items, price, off]);
  async function send() {
    setBusy(true);
    try {
      await submitQuote(rfq.id, rfq.items.map((i) => ({ requirementItemId: i.id, available: !off[i.id], unitPrice: off[i.id] ? 0 : Number(price[i.id] || 0) })), Number(fee || 0));
      toast.success(prior ? "Quotation updated" : "Quotation sent to the customer"); onSent();
    } catch (e) { toast.error(errorMessage(e, "The quotation could not be sent")); } finally { setBusy(false); }
  }
  return <div className="mt-4 space-y-3">
    <div className="overflow-x-auto rounded-2xl border border-stone-200"><table className="w-full min-w-120 text-sm"><thead className="bg-stone-50 text-left text-xs font-black uppercase tracking-wider text-stone-500"><tr><th className="p-3">Item</th><th className="p-3">Quantity</th><th className="p-3">Your price per unit</th><th className="p-3">Cannot supply</th></tr></thead>
      <tbody>{rfq.items.map((i) => <tr key={i.id} className="border-t border-stone-100"><td className="p-3 font-bold">{i.name}{i.brand ? <span className="ml-1 text-xs font-normal text-stone-500">({i.brand})</span> : null}</td><td className="p-3">{i.quantity} {i.unit}</td>
        <td className="p-3"><input type="number" min="0" step="0.01" inputMode="decimal" aria-label={`Price for ${i.name}`} disabled={off[i.id]} value={price[i.id]} onChange={(e) => setPrice((p) => ({ ...p, [i.id]: e.target.value }))} className="w-28 rounded-lg border border-stone-200 px-2 py-1.5 outline-none focus:border-[var(--s-202923,#174C3C)] disabled:bg-stone-100" /></td>
        <td className="p-3"><input type="checkbox" aria-label={`Cannot supply ${i.name}`} checked={off[i.id]} onChange={(e) => setOff((o) => ({ ...o, [i.id]: e.target.checked }))} className="size-4" /></td></tr>)}</tbody></table></div>
    <div className="flex flex-wrap items-end gap-4"><label className="text-xs font-black uppercase tracking-wider text-stone-500">Delivery fee<input type="number" min="0" step="0.01" inputMode="decimal" aria-label="Delivery fee" value={fee} onChange={(e) => setFee(e.target.value)} className="mt-1 block w-28 rounded-lg border border-stone-200 px-2 py-1.5 text-sm font-normal normal-case tracking-normal outline-none focus:border-[var(--s-202923,#174C3C)]" /></label>
      <div className="text-sm"><span className="text-stone-500">Items total</span> <b data-testid="quote-items-total">{money(total)}</b>{Number(fee) > 0 && <span className="text-stone-500"> + delivery {money(Number(fee))}</span>}</div>
      <Button onClick={() => void send()} disabled={busy || total <= 0} className="rounded-xl">{busy ? "Sending…" : prior ? "Update quotation" : "Send quotation"}</Button></div>
  </div>;
}

export function LiveVendorRfqs({ vendor }: { vendor: VendorLite }) {
  const entitled = vendor.plan === "Crown";
  const { data, error, busy, reload } = useLoader(() => (entitled ? loadVendorRfqs(vendor.id) : Promise.resolve([] as VendorRfq[])));
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3"><div className="min-w-0"><p className="text-[10px] font-black uppercase tracking-[.19em] text-[var(--s-a33f27,#174C3C)] sm:text-xs">PACKAGE 3 FEATURE</p><h1 className="mt-1.5 text-lg font-black leading-[1.15] tracking-[-.03em] sm:text-xl">Local RFQ opportunities</h1>
      <p className="mt-2 max-w-3xl text-[13px] leading-6 text-stone-500">You only see RFQs from customers inside your own service radius. Prices stay sealed from other vendors until the customer chooses.</p></div>
      {entitled && <Button variant="outline" onClick={() => void reload()} disabled={busy} className="rounded-xl"><RefreshCcw className={busy ? "animate-spin" : ""} />Refresh</Button>}</div>
    {!entitled && <div className="surface-card sp-empty-state rounded-[28px] border border-dashed p-10 text-center"><div className="mx-auto grid size-14 place-items-center rounded-2xl bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]"><WalletCards className="size-7" /></div><h3 className="mt-4 font-black">Quotations are available on the Crown plan</h3><p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-stone-500">Crown vendors receive customer RFQs inside their service radius and can send quotations. Ask Sheplates operations to upgrade your store.</p></div>}
    {error && <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-700">{error}</p>}
    {entitled && data && !data.length && <div className="surface-card rounded-[28px] border border-dashed p-10 text-center"><ClipboardCheck className="mx-auto size-8 text-[var(--s-a33f27,#174C3C)]" /><h3 className="mt-3 font-black">No RFQs for your store yet</h3><p className="mx-auto mt-2 max-w-md text-sm text-stone-500">When a customer within your service radius posts a monthly requirement, it appears here.</p></div>}
    {entitled && (data || []).map((r) => { const open = rfqIsOpen(r); const q = r.myQuote;
      return <section key={r.id} data-testid="vendor-rfq" aria-label={r.title} className="surface-card rounded-[28px] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-black">{r.title}</h3><p className="mt-0.5 text-xs text-stone-500">{r.items.length} item{r.items.length === 1 ? "" : "s"} · {r.locality} · closes {day(r.quoteDeadline)} · delivery {day(r.deliveryDate)} · {r.fulfilment === "self_pickup" ? "pickup" : "vendor delivery"}</p></div>
          <div className="flex gap-2">{q && <Chip status={q.status} label={q.status === "selected" ? "You won" : q.status === "not_selected" ? "Not selected" : "Quotation sent"} />}<Chip status={open ? r.status : r.status === "awarded" ? "awarded" : "closed"} label={open ? rfqStatusLabel(r.status) : r.status === "awarded" ? "Awarded" : "Closed"} /></div></div>
        {q && !open ? <p className="mt-3 text-sm text-stone-600">Your quotation: <b>{money(q.total + q.deliveryFee)}</b>{q.status === "selected" ? ". The customer chose you. The order appears under Orders once the customer has paid." : q.status === "not_selected" ? ". The customer chose another vendor." : ""}</p>
          : open ? <QuoteForm key={r.id + (q?.id || "")} rfq={r} onSent={() => void reload()} /> : <p className="mt-3 text-sm text-stone-500">This RFQ is closed.</p>}
      </section>; })}
  </div>;
}

/* ---------------------------------------------------------------- operations */

function formatResponseTime(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return "Pending";
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hrs}h ${mins}m`;
}

function participationChipClass(status: string): string {
  if (status.startsWith("Accepted")) return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status.startsWith("Quoted")) return "border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]";
  if (status.startsWith("Not accepted") || status === "Declined") return "border-rose-200 bg-rose-50 text-rose-700";
  return "border-amber-200 bg-amber-50 text-amber-800";
}

export function LiveRfqDesk() {
  const { data, error } = useLoader(loadOpsRfqs, 30_000);
  return <div className="space-y-6">
    <div className="min-w-0"><p className="text-[10px] font-black uppercase tracking-[.19em] text-[var(--s-a33f27,#174C3C)] sm:text-xs">RFQ CONTROL</p><h1 className="mt-1.5 text-lg font-black leading-[1.15] tracking-[-.03em] sm:text-xl">Monthly requirement desk</h1><p className="mt-2 max-w-3xl text-[13px] leading-6 text-stone-500">Every customer requirement, invited Crown vendors, acceptance status, response time, and quoted amounts (INR).</p></div>
    {error && <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-700">{error}</p>}
    {data && !data.length && <div className="surface-card rounded-[28px] border border-dashed p-10 text-center"><ClipboardCheck className="mx-auto size-8 text-[var(--s-a33f27,#174C3C)]" /><h3 className="mt-3 font-black">No RFQs yet</h3><p className="mt-2 text-sm text-stone-500">Customer monthly requirements will appear here.</p></div>}
    {(data || []).map((r) => (
      <div key={r.id} data-testid="ops-rfq" className="surface-card rounded-[26px] p-5">
        <div className="flex flex-wrap justify-between gap-2">
          <div>
            <b>{r.title}</b>
            <div className="text-xs text-stone-500">
              {r.items} items · {r.locality} · delivery {day(r.deliveryDate)}
              {r.quoteDeadline ? ` · closes ${day(r.quoteDeadline)}` : ""}
            </div>
          </div>
          <Chip status={r.status} />
        </div>
        <div className="mt-3 flex flex-wrap gap-4 text-sm">
          <span><b>{r.invited}</b> vendor{r.invited === 1 ? "" : "s"} invited</span>
          <span><b>{r.quotes}</b> quotation{r.quotes === 1 ? "" : "s"} received</span>
          {r.invited === 0 && r.status === "quoting" && <span className="font-black text-amber-700">No Crown vendor covers this address</span>}
        </div>
        {r.vendors.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-2xl border border-stone-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-stone-200 bg-stone-50 text-[11px] font-black uppercase tracking-wider text-stone-500">
                <tr>
                  <th className="px-3.5 py-2.5">Invited vendor</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  <th className="px-3.5 py-2.5">Response time</th>
                  <th className="px-3.5 py-2.5 text-right">Quoted amount (INR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {r.vendors.map((v) => (
                  <tr key={v.vendorId} className="hover:bg-stone-50/70">
                    <td className="px-3.5 py-2.5 font-bold text-[var(--s-1e1f1a,#202923)]">{v.vendorName}</td>
                    <td className="px-3.5 py-2.5">
                      <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${participationChipClass(v.participationStatus)}`}>
                        {v.participationStatus}
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-stone-600">{formatResponseTime(v.responseMinutes)}</td>
                    <td className="px-3.5 py-2.5 text-right font-bold text-[var(--s-1e1f1a,#202923)]">
                      {v.totalQuotedAmount !== null ? (
                        <div>
                          <span>{money(v.totalQuotedAmount)}</span>
                          {v.deliveryFee && v.deliveryFee > 0 ? (
                            <div className="text-[10px] font-normal text-stone-400">
                              Items {money(v.quotedAmount || 0)} + Delivery {money(v.deliveryFee)}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span className="font-normal text-stone-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    ))}
  </div>;
}
