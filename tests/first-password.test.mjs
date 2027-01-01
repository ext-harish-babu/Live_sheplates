import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("first-password API route enforces auth, flag check, password rules, reuse check, and metadata preservation", () => {
  const route = read("app/api/auth/first-password/route.ts");

  // Server-side env var guard (supports ANON or PUBLISHABLE key)
  assert.match(route, /process\.env\.NEXT_PUBLIC_SUPABASE_URL/);
  assert.match(route, /process\.env\.NEXT_PUBLIC_SUPABASE_ANON_KEY\s*\|\|\s*process\.env\.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
  assert.match(route, /process\.env\.SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(route, /NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY/);

  // Bearer token validation & 401 on missing/invalid session
  assert.match(route, /request\.headers\.get\("authorization"\)\?\.replace\(\/\^Bearer\\s\+\/i,\s*""\)/);
  assert.match(route, /admin\.auth\.getUser\(token\)/);
  assert.match(route, /if\s*\(error\s*\|\|\s*!user\?\.email\)\s*return NextResponse\.json\(\{[^}]+\},\s*\{\s*status:\s*401\s*\}\)/);

  // Only flagged one-time-password accounts may use this route (existing users get 409)
  assert.match(route, /if\s*\(user\.app_metadata\?\.must_change_password\s*!==\s*true\)\s*\{[\s\S]*status:\s*409/);

  // Shared password policy validation (reuses lib/password-rules.ts)
  assert.match(route, /import\s*\{\s*passwordProblem\s*\}\s*from\s*"@\/lib\/password-rules"/);
  assert.match(route, /const problem = passwordProblem\(password\)/);
  assert.match(route, /if\s*\(problem\)\s*return NextResponse\.json\(\{\s*error:\s*problem\s*\},\s*\{\s*status:\s*400\s*\}\)/);

  // Prevents reusing the temporary one-time password
  assert.match(route, /\.auth\.signInWithPassword\(\{\s*email:\s*user\.email,\s*password\s*\}\)/);
  assert.match(route, /if\s*\(!same\.error\)\s*\{[\s\S]*different from the one you were given[\s\S]*status:\s*400/);

  // Clears flag while preserving existing app_metadata (roles, provider metadata, etc.)
  assert.match(route, /admin\.auth\.admin\.updateUserById\(user\.id,\s*\{\s*password,\s*app_metadata:\s*\{\s*\.\.\.user\.app_metadata,\s*must_change_password:\s*false\s*\},\s*\}\)/);
  assert.match(route, /return NextResponse\.json\(\{\s*ok:\s*true\s*\}\)/);
});

test("FirstPasswordGate blocks only flagged accounts, validates input, calls API with bearer token, and supports sign-out", () => {
  const gate = read("components/first-password-gate.tsx");

  assert.match(gate, /^"use client";/);
  assert.match(gate, /user\?\.app_metadata\?\.must_change_password\s*===\s*true\s*\?\s*user\.email\s*\|\|\s*""\s*:\s*""/);
  assert.match(gate, /if\s*\(!email\)\s*return <>\{children\}<\/>;/);
  assert.match(gate, /supabase\.auth\.getSession\(\)/);
  assert.match(gate, /supabase\.auth\.onAuthStateChange/);
  assert.match(gate, /passwordProblem\(password\)\s*\|\|\s*\(password\s*!==\s*confirm\s*\?\s*"The two passwords do not match\."\s*:\s*null\)/);
  assert.match(gate, /fetch\("\/api\/auth\/first-password"/);
  assert.match(gate, /Authorization:\s*`Bearer \$\{data\.session\?\.access_token\s*\|\|\s*""\}`/);
  assert.match(gate, /supabase\.auth\.signInWithPassword\(\{\s*email,\s*password\s*\}\)/);
  assert.match(gate, /window\.location\.reload\(\)/);
  assert.match(gate, /window\.location\.assign\("\/\?login=team"\)/);
});

test("app layout wraps children with FirstPasswordGate without blocking unflagged users", () => {
  const layout = read("app/layout.tsx");

  assert.match(layout, /import\s*\{\s*FirstPasswordGate\s*\}\s*from\s*"@\/components\/first-password-gate"/);
  assert.match(layout, /<FirstPasswordGate>\{children\}<\/FirstPasswordGate>/);
});

test("shared password rules reject short or numeric-only passwords and accept valid ones", async () => {
  const { passwordProblem } = await import("../lib/password-rules.ts");

  assert.ok(passwordProblem(""), "empty password must fail");
  assert.ok(passwordProblem("short1"), "under 8 chars must fail");
  assert.ok(passwordProblem("12345678"), "numeric-only password must fail");
  assert.equal(passwordProblem("SafePass1"), null);
  assert.equal(passwordProblem("1234567a"), null);
});

test("preserved staging fixes in next.config.ts, staff shell, and create-vendor route remain intact", () => {
  const nextConfig = read("next.config.ts");
  assert.match(nextConfig, /serverActions:\s*\{\s*bodySizeLimit:\s*"50mb"\s*\}/);

  const staffShell = read("components/staff/shell.tsx");
  assert.doesNotMatch(staffShell, /"P0 Connect vendors"/);
  assert.match(staffShell, /operations:\s*\[[\s\S]*"Taster Vendors"/);
  assert.match(staffShell, /admin:\s*\[[\s\S]*"Taster Vendors"/);

  const createVendor = read("app/api/admin/create-vendor/route.ts");
  assert.match(createVendor, /MAX_COMPLIANCE_PDF_BYTES/);
  assert.match(createVendor, /Record<OptionalComplianceKey,\s*true>/);
  assert.match(createVendor, /fileSizeLimit:\s*"15MB"/);

  // Confirm local customer menu order (Map next to Marketplace) was preserved
  const customerShell = read("components/customer-v2/shell.tsx");
  assert.match(customerShell, /label:\s*"Marketplace"[\s\S]{0,120}label:\s*"Map"[\s\S]{0,120}label:\s*"Food Drop"/);
});

test("mustChangePassword helper and backend route guards block flagged accounts server-side", async () => {
  const { mustChangePassword, FIRST_PASSWORD_REQUIRED_ERROR } = await import("../lib/password-rules.ts");
  assert.equal(mustChangePassword(null), false);
  assert.equal(mustChangePassword({}), false);
  assert.equal(mustChangePassword({ app_metadata: { must_change_password: false } }), false);
  assert.equal(mustChangePassword({ app_metadata: { must_change_password: "true" } }), false);
  assert.equal(mustChangePassword({ app_metadata: { must_change_password: true } }), true);
  assert.ok(FIRST_PASSWORD_REQUIRED_ERROR.length > 0);

  // staffGuard must reject flagged accounts BEFORE role === 'admin' or unscoped shortcuts
  const staffGuard = read("lib/staff-guard.ts");
  const checkIdx = staffGuard.indexOf("mustChangePassword(");
  const adminBypassIdx = staffGuard.indexOf('access.role === "admin"');
  assert.ok(checkIdx > 0 && checkIdx < adminBypassIdx, "staffGuard must block must_change_password before admin bypass");

  for (const route of [
    "app/api/admin/create-user/route.ts",
    "app/api/commerce/route.ts",
    "app/api/payments/razorpay/route.ts",
    "app/api/p0/vendors/route.ts",
    "app/api/vendor/onboarding-flow/route.ts",
    "app/api/vendor/onboarding/route.ts",
    "app/api/auth/profile/route.ts",
  ]) {
    assert.match(read(route), /mustChangePassword\(authData\.user\)/, `${route} must enforce must_change_password`);
  }

  // The password-change endpoint itself must remain accessible to flagged users
  const fpRoute = read("app/api/auth/first-password/route.ts");
  assert.doesNotMatch(fpRoute, /staffGuard\(/);
});

test("preserved staging fixes for batched delivery requests and HTTP 413 message are intact", () => {
  const commerce = read("app/api/commerce/route.ts");
  assert.match(commerce, /third_party_delivery_requests/);
  assert.match(commerce, /Math\.ceil\(orderIds\.length \/ 100\)/);
  assert.match(commerce, /Promise\.all\(idBatches\.map\(deliveryBatch\)\)/);

  const supa = read("lib/supabase.ts");
  assert.match(supa, /response\.status === 413/);
  assert.match(supa, /Keep them under 50 MB in total\./);
});

