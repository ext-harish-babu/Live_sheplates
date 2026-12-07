import { expect, test, type Page } from "@playwright/test";
import { creds, signIn, skipTour } from "./helpers";

// Outlet approval, the sign-up terms box, and the two server checks that stop misuse. Uses only throwaway ZZUI accounts.
const nav = (page: Page, name: string) => page.locator("aside, nav").getByRole("button", { name: new RegExp(`^${name}`) }).first();

/** Remembers the keys the signed-in page sends to the data service, to try the same calls a person could make by hand. */
function watchKeys(page: Page) {
  const keys = { url: "", apikey: "", authorization: "" };
  page.on("request", (request) => {
    const headers = request.headers();
    if (!request.url().includes("/rest/v1/") || !headers.apikey || !headers.authorization || headers.authorization === `Bearer ${headers.apikey}`) return;
    keys.url = request.url().split("/rest/v1/")[0];
    keys.apikey = headers.apikey;
    keys.authorization = headers.authorization;
  });
  return keys;
}

test("a new outlet waits for approval, the vendor cannot open it by hand, and Operations can approve it", async ({ browser }) => {
  const name = `ZZUI Outlet ${Date.now().toString(36)}`;
  const vendorContext = await browser.newContext({ geolocation: { latitude: 13.0418, longitude: 80.2341 }, permissions: ["geolocation"] });
  const vendor = await vendorContext.newPage();
  const keys = watchKeys(vendor);
  await signIn(vendor, "team", creds().vendor);
  await expect(vendor.getByText(/Verified Kitchen/).first()).toBeVisible({ timeout: 30_000 });
  await skipTour(vendor);
  await nav(vendor, "Online shop & POS").click();
  await expect(vendor.getByText("Main outlet").first()).toBeVisible({ timeout: 20_000 });
  await vendor.getByRole("button", { name: /Add POS \/ outlet/ }).click();
  const dialog = vendor.getByRole("dialog");
  await dialog.getByPlaceholder("e.g. Downtown store").fill(name);
  await dialog.locator("textarea").fill("12, Test Street, T Nagar, Chennai 600017");
  // the outlet is pinned from its typed address (the "use my GPS" button was removed: the vendor is often not at the outlet)
  await dialog.getByRole("button", { name: "Find typed address" }).click();
  await expect(dialog.getByText(/Exact pin \d/).first()).toBeVisible({ timeout: 30_000 });
  await dialog.getByPlaceholder("14-digit FSSAI number").fill("12423008000401");
  await dialog.locator("input[type=date]").fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10));
  // GST-registered outlet: the certificate is required and is saved with the vendor's documents
  await dialog.getByRole("group", { name: "Are you GST-registered?" }).getByRole("button", { name: "Yes" }).click();
  await dialog.getByPlaceholder(/15-character GSTIN/).first().fill("33ABCDE1234F1Z5");
  await dialog.getByRole("button", { name: "Submit for approval" }).click();
  await expect(vendor.locator("[data-sonner-toast]").getByText(/Attach the GST certificate PDF/).first()).toBeVisible();
  await dialog.locator('input[type=file][accept=".pdf,application/pdf"]').last().setInputFiles({ name: "zzui-gst.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") });
  await expect(dialog.getByText("zzui-gst.pdf")).toBeVisible();
  await dialog.getByRole("button", { name: "Submit for approval" }).click();
  await expect(vendor.getByText(name).first()).toBeVisible({ timeout: 30_000 });
  await expect(vendor.getByText("Pending approval").first()).toBeVisible();
  await expect(vendor.getByText("Main outlet").first(), "the store itself is still listed").toBeVisible();

  // by hand, with the vendor's own sign-in: the switches stay off
  const headers = { apikey: keys.apikey, authorization: keys.authorization, "content-type": "application/json", prefer: "return=representation" };
  const gstDocs = await (await vendor.request.get(`${keys.url}/rest/v1/vendor_documents?document_type=eq.business_details&select=document_number,metadata`, { headers })).json() as Array<{ document_number: string; metadata: { outletName?: string } }>;
  expect(gstDocs.some((d) => d.document_number === "33ABCDE1234F1Z5" && d.metadata?.outletName === name), "the outlet's GST certificate was saved").toBe(true);
  const target = `${keys.url}/rest/v1/vendor_outlets?name=eq.${encodeURIComponent(name)}`;
  const forced = await vendor.request.patch(target, { headers, data: { active: true, open_today: true } });
  const rows = (await forced.json()) as Array<{ active: boolean; open_today: boolean }>;
  expect(rows.length).toBe(1);
  expect(rows[0]).toMatchObject({ active: false, open_today: false });

  const opsContext = await browser.newContext();
  const ops = await opsContext.newPage();
  await signIn(ops, "team", creds().ops);
  await expect(nav(ops, "Vendor verification")).toBeVisible({ timeout: 30_000 });
  await skipTour(ops);
  await nav(ops, "Vendor verification").click();
  await ops.getByRole("tab", { name: /^All/ }).click();
  await ops.getByRole("button").filter({ hasText: "ZZUI" }).filter({ hasText: "POS pending" }).first().click();
  const card = ops.locator("div.rounded-2xl.border", { hasText: name }).last();
  await card.getByRole("button", { name: /Approve & open/ }).click();
  await expect(card.getByText("Active")).toBeVisible({ timeout: 20_000 });

  await vendor.reload();
  await skipTour(vendor);
  await nav(vendor, "Online shop & POS").click();
  await expect(vendor.getByText(name).first()).toBeVisible({ timeout: 30_000 });
  await expect(vendor.getByText("Pending approval")).toHaveCount(0);
  await vendorContext.close();
  await opsContext.close();
});

test("creating a customer account needs the terms box, for Google too", async ({ page }) => {
  await page.goto("/?login=customer");
  const dialog = page.getByRole("dialog");
  await expect(async () => {
    if (!(await dialog.locator("input[type=email]").isVisible())) await page.getByRole("button", { name: "Sign In" }).first().click({ timeout: 3_000 });
    await expect(dialog.locator("input[type=email]")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(dialog.getByText(/Continuing with Google creates your account/)).toBeVisible();
  await dialog.getByRole("button", { name: "Create account" }).first().click();
  await dialog.getByRole("button", { name: "Continue with Google" }).click();
  await expect(dialog.getByText("Please agree to the Terms & Conditions to create an account.")).toBeVisible();
  await dialog.getByRole("button", { name: "Terms & Conditions" }).first().click();
  await expect(page.getByRole("heading", { name: "Sheplates Terms & Conditions" }).first()).toBeVisible();
});

test("the photo scan refuses callers who are not signed in", async ({ page }) => {
  const response = await page.request.post("/api/requirement-scan", { data: { imageBase64: "data:image/png;base64,AAAA" } });
  expect(response.status()).toBe(401);
});

test("a P0 Connect vendor is not saved without a map location", async ({ page }) => {
  const keys = watchKeys(page);
  await signIn(page, "team", creds().admin);
  await expect(nav(page, "Executive view")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => keys.authorization).not.toBe("");
  const response = await page.request.post("/api/p0/vendors", { headers: { authorization: keys.authorization }, data: { action: "create", name: "ZZUI No Pin", latitude: 0, longitude: 0 } });
  expect(response.status()).toBe(400);
  expect(((await response.json()) as { error: string }).error).toContain("Pin the shop on the map");
});

test("on a phone the search bar has its own line and its filter button opens the filters", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await signIn(page, "customer", creds().customer);
  await skipTour(page);
  const search = page.locator("header .k-search");
  await expect(search).toBeVisible({ timeout: 30_000 });
  expect((await search.boundingBox())!.width).toBeGreaterThan(320);
  // a normal tap: it fails if anything else covers the button
  await search.getByRole("button", { name: /filter/i }).tap();
  await expect(page.locator("aside.k-filters")).toBeInViewport({ timeout: 15_000 });
  await context.close();
});
