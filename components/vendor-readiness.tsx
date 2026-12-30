"use client";

import { useCallback, useEffect, useState } from "react";
import { formatSubscriptionDateDisplay, getIstDateKey } from "@/lib/plans";
import { getAccessToken } from "@/lib/supabase";

const labels = {
  profile: "Store details and fulfilment options",
  catalogue: "Catalogue, prices, descriptions and images",
  delivery: "Delivery area and active delivery team",
  shorts: "Food Shorts",
  drops: "Food Drops",
};
type Check = keyof typeof labels;
type Item = Record<string, string | number | boolean | null>;
type Review = {
  journey: {
    started_at: string; documents_at: string | null; training_at: string | null;
    setup_at: string | null; content_at: string | null; approved_at: string | null;
    checks: Check[]; held: boolean;
  };
  paymentRequired: boolean; activated: string | null; linked: string | null; paid: string | null;
  version: string; required: Check[]; missing: Check[];
  content: { profile: Item; catalogue: Item[]; delivery: string[]; shorts: Item[]; drops: Item[] } | null;
};

function ReviewItems({ section, content }: { section: Check; content: NonNullable<Review["content"]> }) {
  const rows = section === "profile" ? [content.profile] : content[section];
  return <div className="max-h-72 overflow-auto divide-y rounded-lg border bg-white px-3">
    {!rows.length && <p className="py-2">No items ready to review.</p>}
    {rows.map((row, index) => typeof row === "string" ? <div className="py-2" key={index}>{row}</div> :
      <dl key={index} className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 py-3">
        {Object.entries(row).map(([key, value]) => {
          const media = typeof value === "string" && /^https?:\/\//i.test(value) && ["image","video","logo","banner"].includes(key);
          return <div key={key} className="contents"><dt className="capitalize text-stone-500">{key}</dt>
            <dd className="break-words">{media ? <a className="underline" href={String(value)} target="_blank" rel="noreferrer">View {key}</a>
              : typeof value === "boolean" ? value ? "Yes" : "No" : String(value ?? "—")}</dd></div>;
        })}
      </dl>)}
  </div>;
}

export function VendorReadiness({ vendorId, staff = false, onVisibility }: {
  vendorId: string; staff?: boolean; onVisibility?: (visible: boolean) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const run = useCallback(async (operation: string, selected?: Check[], version?: string) => {
    setBusy(true);
    setMessage("");
    try {
      const token = await getAccessToken();
      const response = await fetch("/api/vendor/onboarding-flow", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ action: "vendor_readiness", vendorId, operation, checks: selected, version }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Review unavailable.");
      const result: Review | null = data.readiness;
      setReview(result);
      setChecks(result?.journey.checks || []);
      if (operation === "save") setMessage("Checks saved.");
      return result;
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not load store review.");
    } finally { setBusy(false); }
  }, [vendorId]);
  useEffect(() => { void run("read"); }, [run]);
  if (!review) return message ? <p role="alert">{message} <button type="button" onClick={() => void run("read")}>Retry</button></p> : null;
  const g = review.journey;
  const steps: [number, string, string | null][] = [
    [0, "Onboarding and document approval", g.documents_at],
    [1, !review.paymentRequired ? "Payment not required" : review.linked && !review.paid ? "Link sent · awaiting payment" : "Payment link and confirmation", review.paid],
    [4, "Training and account activation", g.training_at && review.activated],
    [7, review.required.includes("delivery") ? "Catalogue and delivery team" : "Catalogue", g.setup_at],
    [9, review.required.includes("drops") ? "Food Shorts and Food Drops" : "Food Shorts", g.content_at],
    [10, "Final Operations approval", g.held ? null : g.approved_at],
  ];
  const complete = !review.missing.length && review.required.every(check => checks.includes(check));
  async function submit(operation: string) {
    if (operation === "hold" && !window.confirm("Hide this store and block new orders until it is approved again?")) return;
    const result = await run(operation, checks, review?.version);
    if (result && operation !== "save") onVisibility?.(!result.journey.held);
  }
  return <section className="space-y-3 rounded-2xl border bg-stone-50 p-4 text-sm text-stone-900">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{g.held ? "Store on hold" : "Approved to go live"}</h3>
      <button type="button" disabled={busy} onClick={() => void run("read")} className="text-xs underline">Refresh review</button>
    </div>
    {g.held && <p>Target dates guide setup. Only final staff approval makes the store visible and enables ordering.</p>}
    <ol className="grid gap-2 text-xs sm:grid-cols-2">
      {steps.map(([day, label, done]) => {
        const target = new Date(getIstDateKey(new Date(g.started_at)) + "T00:00:00+05:30");
        target.setUTCDate(target.getUTCDate() + day);
        return <li key={day} className="rounded-lg bg-white p-2">
          <b>Day {day} · {formatSubscriptionDateDisplay(target.toISOString())}</b>
          <p>{label}</p><span className={done ? "text-emerald-800" : "text-amber-800"}>
            {done ? "Completed " + formatSubscriptionDateDisplay(done) : day === 1 && !review.paymentRequired ? "Exempt" : "Pending"}</span>
        </li>;
      })}
    </ol>
    {review.activated && g.held && review.missing.length > 0 && <p>Setup needed · {review.missing.map(key => labels[key]).join(", ")}</p>}
    {staff && review.activated && review.content && g.held && <>
      <p>Review all applicable content. Save progress or approve once every check is complete.</p>
      {review.required.map(key => <div key={key} className="space-y-1">
        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" disabled={busy || review.missing.includes(key)} checked={checks.includes(key)}
            onChange={e => setChecks(e.target.checked ? [...checks, key] : checks.filter(k => k !== key))} />
          {labels[key]}
        </label>
        <ReviewItems section={key} content={review.content!} />
      </div>)}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-xl border bg-white p-3" disabled={busy} onClick={() => void submit("save")}>Save checks</button>
        <button type="button" className="rounded-xl bg-emerald-900 p-3 text-white disabled:opacity-50"
          disabled={busy || !complete} onClick={() => void submit("approve")}>Approve and release store</button>
      </div>
    </>}
    {staff && !g.held && <button className="rounded-lg border p-2" type="button" disabled={busy} onClick={() => void submit("hold")}>Put store on hold</button>}
    {message && <p role="status">{message}</p>}
  </section>;
}
