"use client";

import { useEffect, useState } from "react";
import { getAccessToken } from "@/lib/supabase";
import { formatSubscriptionDateDisplay } from "@/lib/plans";
import { benefits, offerError, type Offer } from "@/lib/subscription-offers";

async function requestOffer(body: Record<string, unknown>) {
  const token = await getAccessToken();
  const response = await fetch("/api/vendor/onboarding-flow", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to check offer.");
  return data;
}

type Selection = { key: string; offer: Offer; firstPurchase: boolean; end: string };
const inputStyle = "min-w-0 rounded-lg border bg-white px-3 py-2 text-sm text-stone-900";
const buttonStyle = "rounded-lg bg-[#174C3C] px-4 py-2 text-sm font-bold text-white disabled:opacity-50";

export function useSubscriptionOffer(vendorId: string | undefined, cycle: string, reference?: string, savedCode?: string | null, draft = false) {
  const key = JSON.stringify([vendorId, cycle, reference]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = selection?.key === key ? selection : null;
  useEffect(() => {
    if (!savedCode || (!draft && !reference)) { setBusy(false); return; }
    let cancelled = false;
    setBusy(true);
    requestOffer({ action: draft ? "draft_offer" : "preview_offer", previewOnly: true, code: savedCode, reference, cycle })
      .then(data => {
        if (!cancelled) {
          setSelection({ ...data, key });
          setError("");
        }
      })
      .catch(err => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [savedCode, reference, cycle, key, draft]);
  async function bind(paymentReference?: string) {
    if (!paymentReference && !selected) return;
    if (!paymentReference) throw new Error("Missing payment reference. Refresh and try again.");
    if (selected) {
      const error = offerError(selected.offer, cycle, selected.firstPurchase);
      if (error) throw new Error(error);
    }
    await requestOffer({ action: "bind_offer", reference: paymentReference, code: selected?.offer.code || "",
      expectedEnd: selected?.end });

  }
  return {
    busy, end: selected?.end,
    bind,
    field: <OfferField key={key} selected={selected} onChange={setSelection} contextKey={key}
      cycle={cycle} vendorId={vendorId} reference={reference} draft={draft}
      busy={busy} setBusy={setBusy} error={error} setError={setError} />,
  };
}

function OfferField({ selected, onChange, contextKey, cycle, vendorId, reference, draft, busy, setBusy, error, setError }: {
  draft: boolean; busy: boolean; setBusy: (value: boolean) => void; error: string; setError: (value: string) => void;
  selected: Selection | null; onChange: (selection: Selection | null) => void;
  contextKey: string; cycle: string; vendorId?: string; reference?: string;
}) {
  const [value, setValue] = useState("");

  async function apply() {
    const action = draft ? "draft_offer" : reference ? "bind_offer" : "preview_offer";
    if (selected) {
      setBusy(true);
      try {
        if (draft || reference) await requestOffer({ action, cycle, reference, code: "", remove: true });
        onChange(null);
        setValue("");
        setError("");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not remove offer.");
      } finally {
        setBusy(false);
      }
      return;
    }
    const code = value.trim().toUpperCase();
    const rule = benefits.get(code);
    if (!rule) return setError("Enter a valid offer code.");
    if (rule.cycle !== cycle) return setError("This code does not match the selected billing cycle.");
    setBusy(true);
    try {
      const data = await requestOffer({ action, code, cycle, vendorId, reference });
      const reason = offerError(data.offer, cycle, data.firstPurchase);
      if (reason) throw new Error(reason);
      onChange({ ...data, key: contextKey });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to apply offer.");
    } finally {
      setBusy(false);
    }
  }
  return <div className="my-3 space-y-2 text-sm">
    <div className="flex items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1 font-semibold">Apply Offer Code
        <input className={inputStyle} maxLength={32} disabled={busy || !!selected}
          value={selected?.offer.code || value} onChange={e => { setValue(e.target.value); setError(""); }} />
      </label>
      <button className={buttonStyle} type="button" disabled={busy}
        onClick={() => void apply()}>{selected ? "Remove" : busy ? "Checking…" : "Apply"}</button>
    </div>
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {selected && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">
      <b>{selected.offer.code} applied</b> · {benefits.get(selected.offer.code)?.label}<br />
      Revised expiry if paid today is <b>{formatSubscriptionDateDisplay(selected.end)}</b>. Price unchanged.
      {selected.offer.ends_on && <> Pay by {formatSubscriptionDateDisplay(selected.offer.ends_on)} (IST).</>}
    </p>}
  </div>;
}

export function AdminOffers() {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [message, setMessage] = useState("");
  async function manage(offer?: Offer) {
    try {
      const result = await requestOffer({ action: "manage_offers", ...offer });
      setOffers(result.offers);
      setMessage(offer ? offer.code + " saved." : "");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not load offers.");
    }
  }
  return <details className="my-4 rounded-xl border bg-white p-4 text-stone-900"
    onToggle={e => { if (e.currentTarget.open) void manage(); }}>
    <summary className="cursor-pointer font-bold">Vendor subscription offers</summary>
    <p className="my-2 text-sm">Dates are inclusive in India. Leave an end date blank for ongoing availability.</p>
    {offers.map(offer => <form key={JSON.stringify(offer)} className="flex flex-wrap items-end gap-3 border-t py-3 text-sm"
      onSubmit={e => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        void manage({ code: offer.code, active: fields.has("active"),
          starts_on: String(fields.get("start")) || null, ends_on: String(fields.get("end")) || null });
      }}>
      <div className="grow"><b>{offer.code}</b><br />{benefits.get(offer.code)?.label}</div>
      <label><input name="active" type="checkbox" defaultChecked={offer.active} /> Active</label>
      <label className="grid">Starts<input name="start" className={inputStyle} type="date" defaultValue={offer.starts_on || ""} /></label>
      <label className="grid">Ends<input name="end" className={inputStyle} type="date" defaultValue={offer.ends_on || ""} /></label>
      <button className={buttonStyle}>Save</button>
    </form>)}
    <p role="status">{message}</p>
  </details>;
}
