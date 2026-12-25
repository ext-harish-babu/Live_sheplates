"use client";

import { useEffect, useRef, useState } from "react";
import { POSTER_BUCKET, POSTER_LIMIT, POSTER_TYPES, posterMime } from "@/lib/campaign-poster";
import { getSupabaseBrowserClient } from "@/lib/supabase";

// Preview local selections immediately. Stored posters are read under the viewer's storage policy.
export function usePoster(path?: string) {
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!path || path.startsWith("data:")) return;
    let disposed = false;
    let url = "";
    const client = getSupabaseBrowserClient();
    void client?.storage.from(POSTER_BUCKET).download(path).then(({ data }) => {
      if (disposed || !data) return;
      url = URL.createObjectURL(data);
      setLoaded({ path, url });
    });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return path?.startsWith("data:") ? path : loaded && loaded.path === path ? loaded.url : undefined;
}

export function PosterPreview({ path }: { path: string }) {
  const src = usePoster(path);
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="Campaign poster" className="max-h-64 w-full rounded-2xl bg-stone-50 object-contain" />
  ) : <p className="text-sm">Poster preview unavailable or loading</p>;
}

export function PosterField({ value, onChange, disabled, onReading }: {
  value?: string; onChange: (value: string) => void; disabled: boolean; onReading: (busy: boolean) => void;
}) {
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onReading(false);
    };
  }, [onReading]);

  async function select(file: File) {
    setError("");
    if (!file.size || file.size > POSTER_LIMIT) return setError("Choose a non-empty image up to 2 MB.");
    setReading(true);
    onReading(true);
    try {
      if (!POSTER_TYPES.includes(file.type) || posterMime(new Uint8Array(await file.slice(0, 12).arrayBuffer())) !== file.type)
        throw new Error();
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const image = new Image();
      image.src = url;
      await image.decode();
      if (mounted.current) onChange(url);
    } catch {
      setError("Choose a valid JPG, PNG or WebP image.");
    } finally {
      setReading(false);
      if (mounted.current) onReading(false);
    }
  }
  return <fieldset className="min-w-0 space-y-2" disabled={disabled || reading}>
    <legend className="text-sm font-bold">Campaign Poster Image *</legend>
    <p className="text-xs text-stone-500">JPG, PNG or WebP up to 2 MB. Landscape recommended.</p>
    {value && <PosterPreview path={value} />}
    <div className="flex items-center gap-3">
      <label className="cursor-pointer rounded-xl border px-4 py-2 text-sm font-semibold focus-within:ring-2">
        {reading ? "Checking image?" : value ? "Replace poster" : "Upload poster"}
        <input type="file" className="sr-only" aria-label="Campaign Poster Image" aria-required={!value}
          accept={POSTER_TYPES.join(",")} onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void select(file);
          }} />
      </label>
      {value && <button type="button" className="text-sm text-red-700" onClick={() => { setError(""); onChange(""); }}>Remove poster</button>}
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </fieldset>;
}
