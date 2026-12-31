import { useEffect, useState } from "react";
import { getSupabaseBrowserClient, isLiveSupabaseMode } from "./supabase";

let dismissalRpcUnavailable = false;

function demoIds(key: string): string[] {
  return JSON.parse(localStorage.getItem(key) ?? "[]");
}

// Separate from the commerce snapshot: refreshing orders must never undo a dismissal.
export function usePastScheduleDismissals(customer: string) {
  const live = isLiveSupabaseMode();
  const key = "sheplates-past-schedules:" + customer;
  const [loaded, setLoaded] = useState<{ key: string; ids: Set<string> | null }>();
  const [retry, setRetry] = useState(0);
  const [removing, setRemoving] = useState("");
  const ids = loaded?.key === key ? loaded.ids : undefined;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (live && dismissalRpcUnavailable) {
        if (!cancelled) setLoaded({ key, ids: null });
        return;
      }
      try {
        const result = live
          ? await getSupabaseBrowserClient()?.rpc("dismissed_past_schedule_ids")
          : { data: demoIds(key), error: null };
        if (result?.error && (result.error.code === "PGRST202" || result.error.code === "42883" || /could not find the function|does not exist/i.test(result.error.message || ""))) {
          dismissalRpcUnavailable = true;
        }
        if (!result || result.error || !Array.isArray(result.data)) throw new Error();
        if (!cancelled) setLoaded({ key, ids: new Set<string>(result.data) });
      } catch {
        if (!cancelled) setLoaded({ key, ids: null });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [key, live, retry]);

  async function remove(id: string) {
    setRemoving(id);
    try {
      if (live) {
        const result = await getSupabaseBrowserClient()?.rpc("dismiss_past_schedule", { p_schedule_id: id });
        if (!result || result.error) throw new Error("Could not remove this past schedule. Please try again.");
      } else {
        localStorage.setItem(key, JSON.stringify([...new Set([...demoIds(key), id])]));
      }
      setLoaded(current => current?.key === key && current.ids
        ? { key, ids: new Set(current.ids).add(id) } : current);
    } finally {
      setRemoving("");
    }
  }

  return { ids, removing, remove, reload: () => setRetry(value => value + 1) };
}
