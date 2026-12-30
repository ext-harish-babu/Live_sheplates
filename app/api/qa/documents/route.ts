import { createClient } from "@supabase/supabase-js";
import { staffGuard } from "@/lib/staff-guard";
import { canRoleInspectVendorDocument } from "@/lib/document-privacy";
import { documentQaEnabled, QA_LABEL, validateVendorDocumentWithAi } from "@/lib/document-validation-server";
import { hasValidPdfSignature, MAX_DOCUMENT_VALIDATION_BYTES } from "@/lib/document-validation";
import { sampleTypes, needsAddress, type SampleRow, type SampleType } from "@/lib/document-qa";

export const dynamic = "force-dynamic";
type Fixture = Pick<SampleRow, "id" | "type" | "status"> & {
  owner: string;
  bytes: Uint8Array<ArrayBuffer>;
  created: number;
  reviewer?: string;
};
// Process-local only. Never issue a vendor ID, storage path or real approval.
const fixtures = new Map<string, Fixture>();
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status = 400) => Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  if (!documentQaEnabled()) return fail("Not found", 404);
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!token || !url || !key) return fail("Sign in first.", 401);
  const caller = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: { user } } = await caller.auth.getUser(token);
  if (!user) return fail("Sign in first.", 401);
  const { data: profile } = await caller.from("profiles").select("role").eq("id", user.id).maybeSingle();
  const role = profile?.role;
  if (!["admin", "operations", "vendor"].includes(role)) return fail("Access denied.", 403);
  const action = new URL(request.url).searchParams.get("action");
  const write = action === "verify" || action === "reject" || action === "upload";
  if (role === "operations") {
    const denied = await staffGuard(caller, { module: "vendor_verification", need: "read" });
    if (denied) return denied;
  }
  const staff = role === "admin" || (role === "operations" &&
    !(await staffGuard(caller, { module: "vendor_verification", need: "write" })));
  if (write && !staff && !(role === "vendor" && action === "upload")) return fail("Access denied.", 403);
  for (const [id, row] of fixtures) {
    if (Date.now() - row.created >= 3600000) fixtures.delete(id);
  }
  const visible = (row: Fixture) => role !== "vendor" || row.owner === user.id;
  const inspect = (row: Fixture) => canRoleInspectVendorDocument({ role, documentStatus: row.status }).allowed;
  if (action === "upload") {
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const type = String(form?.get("type")) as SampleType;
    if (!Object.hasOwn(sampleTypes, type) || !(file instanceof File) || file.size > MAX_DOCUMENT_VALIDATION_BYTES)
      return fail("Choose a supported sample PDF up to 15 MB.");
    const address = needsAddress(type) ? String(form?.get("address") || "").trim() : "";
    if (needsAddress(type) && (!address || address.length > 500)) return fail("Enter the expected premises address.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasValidPdfSignature(bytes)) return fail("Invalid PDF.");
    const result = await validateVendorDocumentWithAi({
      bytes, fileName: "document.pdf", mimeType: "application/pdf",
      expectedType: sampleTypes[type], expectedSubType: type, qa: { address },
    });
    if (!result.aiEvaluated) return fail("AI screening unavailable. No sample stored.", 503);
    if (result.status !== "manual_verification_required" || result.canProceed || result.reason !== QA_LABEL)
      return fail(result.reason, 422);
    if (fixtures.size >= 20) return fail("Sample storage full. Records expire after one hour.", 429);
    const id = crypto.randomUUID();
    fixtures.set(id, { id, owner: user.id, type, bytes, status: "pending", created: Date.now() });
  } else if (action !== "list") {
    const row = fixtures.get(new URL(request.url).searchParams.get("id") || "");
    if (!row || !visible(row)) return fail("Sample not found.", 404);
    if (!inspect(row)) return fail("Inspection restricted.", 403);
    if (action === "inspect") {
      console.info("QA document inspection", { user: user.id, role, id: row.id });
      return new Response(row.bytes, { headers: { ...headers, "Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff" } });
    }
    if (!staff || (action !== "verify" && action !== "reject")) return fail("Access denied.", 403);
    if (row.status !== "pending") return fail("Already reviewed.", 409);
    row.status = action === "verify" ? "verified" : "rejected";
    row.reviewer = user.id;
  }
  const rows: SampleRow[] = Array.from(fixtures.values()).filter(visible).map(row => ({
    id: row.id, type: row.type, status: row.status, label: QA_LABEL,
    inspect: inspect(row), review: staff && row.status === "pending" && inspect(row),
  }));
  return Response.json({ rows, upload: staff || role === "vendor" }, { headers });
}
