import { test, expect, type Page } from "@playwright/test";
import { creds, signIn, skipTour } from "./helpers";

// Campaign requests (vendor → Super Admin) and business category changes (vendor → Operations). Throwaway ZZUI accounts only.
test.describe.configure({ mode: "serial" });
let page: Page;
test.beforeAll(async ({ browser }) => { page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage(); });
test.afterAll(async () => { await page.context().close(); });
const nav = (name: string) => page.locator("aside, nav").getByRole("button", { name: new RegExp(`^${name}`) }).first();
const go = async (name: string) => { await nav(name).click(); };
async function reset() { await page.goto("/"); await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); }); await page.context().clearCookies(); }
const stamp = Date.now().toString().slice(-6);
const declineName = `ZZUI decline me ${stamp}`;
const approveName = `ZZUI approve me ${stamp}`;
const newCategory = `ZZUI Category ${stamp}`;
/** Calls the app's own API with the signed-in person's session, the way the screens do. */
async function api(body: Record<string, unknown>) {
  return page.evaluate(async (payload) => {
    const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k));
    const token = key ? JSON.parse(localStorage.getItem(key) || "{}").access_token : "";
    const response = await fetch("/api/commerce", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(payload) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  }, body);
}
async function asVendor() {
  await signIn(page, "team", creds().vendor);
  await expect(page.getByText(/Verified Kitchen/).first()).toBeVisible({ timeout: 30_000 });
  await skipTour(page);
}

test("a vendor's campaign requests are saved, and survive a reload", async () => {
  await asVendor();
  await go("Campaign request");
  const unsupported = await api({ action: "submit_campaign_request", channel: "Push notification" });
  expect(unsupported.status).toBe(400);
  expect(unsupported.body).toMatchObject({ error: "Campaigns only support Homepage Banner." });
  for (const name of [declineName, approveName]) {
    await page.getByPlaceholder("e.g. Weekend Bakery Special").fill(name);
    await page.getByPlaceholder("e.g. 15% off on orders above ₹299").fill("ZZUI 10% off");
    await page.getByLabel("Campaign Poster Image").setInputFiles("public/icon-192.png");
    await expect(page.getByAltText("Campaign poster")).toBeVisible();
    await page.getByRole("button", { name: "Submit campaign request" }).click();
    await expect(page.locator("[data-sonner-toast]").getByText("Campaign request submitted to Admin").first()).toBeVisible({ timeout: 20_000 });
  }
  await page.reload(); await skipTour(page); await go("Campaign request");
  for (const name of [declineName, approveName]) await expect(page.locator("div.surface-card", { hasText: name }).first()).toContainText("Pending", { timeout: 30_000 });
  // only the Super Admin may decide; a vendor calling the decision directly is refused
  const forged = await api({ action: "decide_campaign_request", requestId: "00000000-0000-0000-0000-000000000000", approved: true });
  expect(forged.status).toBe(403);
  await reset();
});

test("the Super Admin sees them on another sign-in, declines one and approves the other", async () => {
  await signIn(page, "team", creds().admin);
  await expect(nav("Executive view")).toBeVisible({ timeout: 30_000 });
  await skipTour(page); await go("Homepage & campaigns");
  const declineCard = page.locator("div.rounded-2xl", { hasText: declineName }).first();
  await expect(declineCard).toBeVisible({ timeout: 30_000 });
  await declineCard.getByRole("button", { name: "Reject" }).click();
  await expect(declineCard).toContainText("Rejected", { timeout: 20_000 });
  const approveCard = page.locator("div.rounded-2xl", { hasText: approveName }).first();
  await expect(approveCard.getByAltText("Campaign poster")).toBeVisible();
  await approveCard.getByRole("button", { name: "Create campaign" }).click();
  // the campaign form opens filled in from the request; it is closed without saving a campaign
  const form = page.getByRole("dialog");
  await expect(form).toBeVisible({ timeout: 20_000 });
  await expect(form.getByLabel("Campaign name", { exact: true })).toHaveValue(approveName);
  await expect(form.getByAltText("Campaign poster")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(approveCard).toContainText("Approved", { timeout: 20_000 });
  await page.reload(); await skipTour(page); await go("Homepage & campaigns");
  await expect(page.locator("div.rounded-2xl", { hasText: declineName }).first()).toContainText("Rejected", { timeout: 30_000 });
  await expect(page.locator("div.rounded-2xl", { hasText: approveName }).first()).toContainText("Approved");
  await reset();
});

test("the vendor sees both decisions", async () => {
  await asVendor();
  await go("Campaign request");
  await expect(page.locator("div.surface-card", { hasText: declineName }).first()).toContainText("Rejected", { timeout: 30_000 });
  await expect(page.locator("div.surface-card", { hasText: approveName }).first()).toContainText("Approved");
});

test("asking for a new business category keeps the shop open", async () => {
  const asked = await api({ action: "request_category_change", requestedCategory: newCategory });
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  await page.reload(); await skipTour(page);
  await go("Store & radius");
  const openSwitch = page.locator('[data-tour="store-open"]');
  await expect(openSwitch).toContainText(/awaiting approval/i, { timeout: 30_000 });
  await expect(openSwitch.getByRole("switch")).toBeEnabled();
  await go("Online shop & POS");
  await expect(page.getByText(/stays open under the current category/i).first()).toBeVisible({ timeout: 30_000 });
  await reset();
});

test("Operations approves the category change, and the vendor's category is updated", async () => {
  await signIn(page, "team", creds().ops);
  await expect(nav("Vendor verification")).toBeVisible({ timeout: 30_000 });
  await skipTour(page); await go("Vendor verification");
  await page.getByText(/ZZUI Verified Kitchen/).first().click();
  await expect(page.getByText(`Requested: ${newCategory}`).first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Approve change" }).click();
  await expect(page.locator("[data-sonner-toast]").first()).toBeVisible({ timeout: 20_000 });
  await page.reload(); await skipTour(page); await go("Vendor verification");
  await page.getByText(/ZZUI Verified Kitchen/).first().click();
  await expect(page.getByText(`Requested: ${newCategory}`)).toHaveCount(0, { timeout: 30_000 });
  await reset();
});
