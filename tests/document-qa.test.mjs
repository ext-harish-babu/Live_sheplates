import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as validation from "../lib/document-validation.ts";
import * as privacy from "../lib/document-privacy.ts";
import * as types from "../lib/document-qa.ts";

function load(path, deps, env) {
  const js = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("exports", "require", "process", js)(exports, key => {
    assert.ok(deps[key], key);
    return deps[key];
  }, { env });
  return exports;
}

test("QA samples are isolated, screened and reviewed under live role checks", async () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: "mock", NEXT_PUBLIC_SUPABASE_ANON_KEY: "mock" };
  let role = "vendor", user = "one", key = true, write = true;
  const fields = { clearlyMarkedSample: true, requiredFieldsPresent: true, addressMatches: true,
    matchesExpected: true, isReadable: true, confidence: 0.98, validationStatus: "accepted" };
  const ai = load("lib/document-validation-server.ts", {
    "./document-validation.ts": validation,
    "./uruv-ai.ts": {
      uruvApiKey: () => key,
      uruvChat: async () => ({ choices: [{ message: { content: JSON.stringify(fields) } }] }),
    },
  }, env);
  const { POST } = load("app/api/qa/documents/route.ts", {
    "@/lib/document-validation-server": ai, "@/lib/document-validation": validation,
    "@/lib/document-privacy": privacy, "@/lib/document-qa": types,
    "@/lib/staff-guard": { staffGuard: (_, rule) => rule.need === "write" && !write ? new Response(null, { status: 403 }) : null },
    "@supabase/supabase-js": { createClient: () => ({
      auth: { getUser: () => ({ data: { user: { id: user } } }) },
      from(table) {
        assert.equal(table, "profiles");
        return { select: () => ({ eq: () => ({ maybeSingle: () => ({ data: { role } }) }) }) };
      },
    }) },
  }, env);
  const pdf = "%PDF-1.7 sample fixture";
  const form = new FormData();
  form.set("file", new File([pdf], "test.pdf", { type: "application/pdf" }));
  form.set("type", "Rental Agreement");
  const run = (action, id = "") => POST(new Request(`http://localhost/?action=${action}&id=${id}`, {
    method: "POST", headers: { Authorization: "Bearer mock" }, body: action === "upload" ? form : undefined,
  }));
  env.NODE_ENV = "development";
  assert.equal((await run("list")).status, 404);
  env.VENDOR_DOCUMENT_QA = "true";
  env.NODE_ENV = "production";
  assert.equal((await run("upload")).status, 404);
  const realUpload = { bytes: Buffer.from(pdf), expectedType: "address_proof",
    expectedSubType: "Rental Agreement", fileName: "document.pdf", mimeType: "application/pdf" };
  assert.equal((await ai.validateVendorDocumentWithAi({ ...realUpload, qa: { address: "test" } })).canProceed, false);
  env.NODE_ENV = "development";
  assert.equal((await ai.validateVendorDocumentWithAi(realUpload)).status, "invalid_document");
  fields.clearlyMarkedSample = false;
  assert.equal((await ai.validateVendorDocumentWithAi(realUpload)).status, "accepted");
  fields.clearlyMarkedSample = true;
  assert.equal((await run("upload")).status, 400);
  form.set("address", "12 Test Lane, Chennai 600001");
  for (const field of ["clearlyMarkedSample", "isReadable", "matchesExpected", "requiredFieldsPresent", "addressMatches"]) {
    fields[field] = false;
    assert.equal((await run("upload")).status, 422, field);
    fields[field] = true;
  }
  key = false;
  assert.equal((await run("upload")).status, 503);
  key = true;
  const { rows } = await (await run("upload")).json();
  assert.equal(rows.length, 1);
  const { id, label } = rows[0];
  assert.equal(label, "Test Document – Manual Verification Required");
  assert.equal((await run("verify", id)).status, 403);
  user = "two";
  assert.equal((await run("inspect", id)).status, 404);
  role = "operations";
  write = false;
  assert.equal((await run("verify", id)).status, 403);
  write = true;
  assert.equal(await (await run("inspect", id)).text(), pdf);
  assert.equal((await (await run("verify", id)).json()).rows[0].status, "verified");
  assert.equal((await run("inspect", id)).status, 403);
  role = "admin";
  assert.equal((await run("inspect", id)).status, 200);
  const second = (await (await run("upload")).json()).rows[1];
  assert.equal((await (await run("reject", second.id)).json()).rows[1].status, "rejected");
});
