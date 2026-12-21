import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Serves the agreement, terms and policy files from public/docs with the right type, so a PDF opens in the browser tab instead of downloading.
 * The plain static file is sent as a generic download by the production server; this route says it is a PDF and to show it inline.
 * Only plain file names in that folder are served (no folders, no "..").
 */
const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8" };

export async function GET(request: Request, context: { params: Promise<{ file: string }> }) {
  const { file } = await context.params;
  let name = "";
  try {
    name = decodeURIComponent(String(file || ""));
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const type = TYPES[path.extname(name).toLowerCase()];
  if (!type || !/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) return new Response("Not found", { status: 404 });
  const headers = { "Content-Type": type, "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" };
  try {
    const bytes = await readFile(path.join(process.cwd(), "public", "docs", name));
    return new Response(new Uint8Array(bytes), { headers });
  } catch {
    try {
      const staticRes = await fetch(new URL(`/docs/${encodeURIComponent(name)}`, request.url));
      if (staticRes.ok) return new Response(staticRes.body, { status: 200, headers });
    } catch { /* fall through */ }
    return new Response("Not found", { status: 404 });
  }
}
