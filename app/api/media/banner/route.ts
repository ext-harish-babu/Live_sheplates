// The website's banner video. Static files are served without a video type or byte ranges, which iPhones need.
import { readFile } from "node:fs/promises";
import path from "node:path";

let video: Promise<Uint8Array> | null = null;
const load = () => (video ??= readFile(path.join(process.cwd(), "public", "design", "landing", "banner.mp4")).catch((error) => { video = null; throw error; }));

export async function GET(request: Request) {
  const bytes = await load();
  const size = bytes.byteLength;
  const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=86400" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!range || (!range[1] && !range[2])) return new Response(bytes as BodyInit, { headers: { ...headers, "Content-Length": String(size) } });
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  return new Response(bytes.slice(start, end + 1) as BodyInit, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
}
