"use client";

import { useEffect, useState } from "react";
import { getAccessToken } from "@/lib/supabase";
import { needsAddress, sampleTypes, type SampleRow, type SampleType } from "@/lib/document-qa";

export default function SampleReview() {
  const [type, setType] = useState<SampleType>("Rental Agreement");
  const [rows, setRows] = useState<SampleRow[]>([]);
  const [upload, setUpload] = useState(false);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: string, id = "", body?: FormData) {
    setBusy(true);
    setError("");
    setPreview("");
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in as a vendor, Operations or Admin, then refresh.");
      const response = await fetch(`/api/qa/documents?action=${action}&id=${id}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}` }, body,
      });
      if (!response.ok) throw new Error((await response.json()).error || "Request failed.");
      if (action === "inspect") setPreview(URL.createObjectURL(await response.blob()));
      else {
        const data = await response.json();
        setRows(data.rows);
        setUpload(data.upload);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void run("list"); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  return <main className="mx-auto max-w-3xl space-y-5 p-6 text-slate-900">
    <h1 className="text-2xl font-bold">Document QA · Development only</h1>
    <p>Use fictional PDFs visibly marked SAMPLE or TEST ONLY. Reviews cannot approve a vendor. Samples expire after one hour or a server restart.</p>
    {upload && <form onSubmit={event => {
      event.preventDefault();
      void run("upload", "", new FormData(event.currentTarget));
    }}>
      <fieldset disabled={busy} className="grid gap-4 rounded-xl border bg-white p-5">
        <label>Document type
          <select className="block w-full rounded border p-2" name="type" value={type} onChange={event => setType(event.target.value as SampleType)}>
            {Object.keys(sampleTypes).map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        {needsAddress(type) && <label>Expected operating address
          <textarea className="block w-full rounded border p-2" name="address" required maxLength={500} />
        </label>}
        <input aria-label="Sample PDF" type="file" name="file" accept="application/pdf" required />
        <button className="rounded bg-slate-900 p-3 text-white">Upload and validate</button>
      </fieldset>
    </form>}
    <button disabled={busy} className="underline" onClick={() => run("list")}>Refresh samples</button>
    {busy && <p role="status">Processing…</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {preview && <><button onClick={() => setPreview("")}>Close preview</button>
      <iframe title="Sample document" className="h-[65vh] w-full" src={preview} /></>}
    {rows.map(row => <article key={row.id} className="space-y-2 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">{row.type} · {row.id.slice(0, 8)}</h2>
      <p>{row.label}</p>
      <p>QA decision · {row.status}</p>
      <fieldset className="flex gap-5 underline" disabled={busy}>
        {row.inspect && <button onClick={() => run("inspect", row.id)}>Inspect</button>}
        {row.review && <><button onClick={() => run("verify", row.id)}>Verify</button>
          <button onClick={() => run("reject", row.id)}>Reject</button></>}
      </fieldset>
    </article>)}
  </main>;
}
