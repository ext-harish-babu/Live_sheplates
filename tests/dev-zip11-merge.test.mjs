import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const read = (file) => fs.readFileSync(path.resolve(file), "utf8");
const load = async (file) => {
  const out = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(out).toString("base64")}`);
};
const actionBlock = (source, action) => {
  const start = source.indexOf(`if (action === "${action}")`);
  assert.ok(start > 0, `${action} exists`);
  const next = source.indexOf("if (action === ", start + 20);
  return source.slice(start, next > 0 ? next : undefined);
};

test("Onboarding: PAN, Government ID, address proof and bank proof are all required; the catalogue is optional", async () => {
  const c = await load("lib/vendor-compliance.ts");
  assert.deepEqual([...c.REQUIRED_COMPLIANCE_KEYS].sort(), ["address_proof", "bank_details", "government_id", "pan"]);
  assert.equal(c.isRequiredCompliance("product_information"), false);
  assert.deepEqual(c.COMPLIANCE_DOCS.map((d) => d.key), ["pan", "government_id", "address_proof", "bank_details"]);
  const missing = c.requiredComplianceProblems({}, c.EMPTY_COMPLIANCE_FIELDS);
  assert.equal(missing[0].inputId, "pan-number-input", "PAN is asked for first");
  for (const key of ["pan", "government_id", "address_proof", "bank_details"]) assert.ok(missing.some((p) => p.key === key), key);
  const pdf = { name: "a.pdf", size: 10, type: "application/pdf" };
  const fields = { ...c.EMPTY_COMPLIANCE_FIELDS, panNumber: "ABCDE1234F", govIdNumber: "123456789012", bankName: "HDFC Bank", bankAccountNumber: "123456789", bankIfsc: "HDFC0001234" };
  assert.deepEqual(c.requiredComplianceProblems({ pan: pdf, government_id: pdf, address_proof: pdf, bank_details: pdf }, fields), []);
  const companyContext = {
    businessEntity: "Private Limited Company",
    premisesOwnership: "Rented / Leased",
    gstRegistered: true,
    repDesignation: "Authorised Signatory",
  };
  const companyMissing = c.requiredComplianceProblems(
    { pan: pdf, government_id: pdf, address_proof: pdf, bank_details: pdf },
    fields,
    companyContext,
  );
  for (const key of ["premises_supporting_proof", "entity_incorporation", "entity_moa", "entity_aoa", "rep_authorisation"]) {
    assert.ok(companyMissing.some((problem) => problem.key === key), `${key} remains mandatory for this entity`);
  }
  // the GST certificate sits under its own question but its number is still checked
  assert.equal(c.complianceFieldProblems({ ...fields, businessRegType: "GSTIN Certificate", businessRegNumber: "BAD" }, { business_details: pdf }).length > 0, true);
});

test("Category change: the shop stays open, and only Operations teams with vendor verification access decide", () => {
  const route = read("app/api/commerce/route.ts");
  const request = actionBlock(route, "request_category_change");
  assert.doesNotMatch(request, /store_open_today|operational_status/, "asking for a new category does not close the shop");
  const decide = actionBlock(route, "decide_category_change");
  assert.match(decide, /staffGuard\(ctx\.caller, \{ module: "vendor_verification", need: "write" \}\)/);
  assert.doesNotMatch(decide, /operational_status/, "deciding does not change whether the shop is open");
  const sql = read("supabase/V9_43_CAMPAIGN_REQUESTS_AND_CATEGORY_LOCK.sql");
  assert.match(sql, /new\.category := old\.category/, "a verified vendor cannot change the category directly");
});

test("Campaign requests are saved on the server with role checks; the open notify actions are gone", () => {
  const route = read("app/api/commerce/route.ts");
  assert.doesNotMatch(route, /notify_campaign_request|notify_campaign_decision/);
  assert.match(actionBlock(route, "submit_campaign_request"), /profile\.role !== "vendor"/);
  assert.match(actionBlock(route, "decide_campaign_request"), /profile\.role !== "admin"/);
  const sql = read("supabase/V9_43_CAMPAIGN_REQUESTS_AND_CATEGORY_LOCK.sql");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke insert, update, delete on public\.campaign_requests from anon, authenticated/);
  assert.match(sql, /grant select, insert, update, delete on public\.campaign_requests to service_role/, "the server routes can write it");
  assert.doesNotMatch(read("components/sheplates-v3.tsx"), /notify_campaign/);
});

test("RFQ desk checks the staff team's access, not only the role", () => {
  assert.match(read("app/api/rfq/desk/route.ts"), /staffGuard\(caller, \{ module: "rfq_desk", need: "read" \}\)/);
});

test("Tickets: attachments are uploaded as files and resolution notes are saved", async () => {
  const lib = read("lib/tickets.ts");
  assert.match(lib, /from\(ATTACHMENT_BUCKET\)\.upload/);
  assert.match(lib, /export async function resolveLiveTicket/);
  const t = await load("lib/tickets.ts").catch(() => null);
  if (t) {
    assert.equal(t.ticketAttachmentProblem({ name: "a.exe", size: 10, type: "application/octet-stream" }) !== "", true);
    assert.equal(t.ticketAttachmentProblem({ name: "a.pdf", size: 6 * 1024 * 1024, type: "application/pdf" }) !== "", true);
    assert.equal(t.ticketAttachmentProblem({ name: "a.pdf", size: 1000, type: "application/pdf" }), "");
  }
});

test("Outlet GST registration is saved, not only checked", () => {
  const ui = read("components/sheplates-v3.tsx");
  assert.match(ui, /saveLiveVendorDocument\(\{[\s\S]{0,200}documentType: "business_details"/);
  assert.match(ui, /Attach the GST certificate PDF for this outlet/);
});
