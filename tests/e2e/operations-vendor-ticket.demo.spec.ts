import { expect, test } from "@playwright/test";
import { buildDemoState } from "./fixtures/demo-state";

test("Operations records a vendor request and both the vendor and Admin see it", async ({ page }) => {
  test.setTimeout(90000);
  const state = buildDemoState();
  const vendor = state.vendors[0];
  const subject = "Check delivery area for my kitchen";
  await page.addInitScript((seed) => {
    if (!localStorage.getItem("sheplates-v3-session")) {
      localStorage.setItem("sheplates-v3-state", JSON.stringify(seed));
      localStorage.setItem("sheplates-v3-session", JSON.stringify({
        email: "operations@sheplates.demo", name: "Ops", role: "operations", toursCompleted: ["operations_v1"],
      }));
    }
  }, state);
  async function openTickets() {
    await page.goto("/");
    await page.waitForSelector(".k-app");
    const toggle = page.getByRole("button", { name: "Toggle navigation" });
    if (await toggle.isVisible() && !await page.locator(".k-app.menu-open").count()) await toggle.click();
    await page.locator("aside.k-side nav").getByRole("button", { name: /Ticket centre/i }).click();
  }
  await openTickets();
  await page.getByLabel("Subject").fill(subject);
  await page.getByRole("textbox", { name: "Details", exact: true }).fill("Please confirm the service radius.");
  const submit = page.getByRole("button", { name: "Create ticket" });
  await submit.click();
  await expect(page.getByText("Select a vendor from the list.")).toBeVisible();
  await page.getByRole("combobox", { name: "Select Vendor" }).fill(vendor.businessName);
  await page.getByRole("option").filter({ hasText: vendor.businessName }).first().click();
  await page.getByLabel("Request Received Via").selectOption("Other (specify)");
  await submit.click();
  await expect(page.getByText("Specify how the request was received.")).toBeVisible();
  await page.getByLabel(/Specify request source/).fill("Video call");
  await submit.click();
  const card = page.locator(".surface-card").filter({ hasText: subject }).filter({ hasText: "Video call" });
  await expect(card).toContainText(vendor.businessName);
  for (const role of ["admin", "vendor"]) {
    await page.evaluate(({ role, email }) => {
      localStorage.setItem("sheplates-v3-session", JSON.stringify({ role, email, name: role, toursCompleted: [role + "_v1"] }));
    }, { role, email: role === "vendor" ? vendor.ownerEmail : "admin@sheplates.demo" });
    await openTickets();
    await expect(card).toContainText(vendor.businessName);
  }
});
