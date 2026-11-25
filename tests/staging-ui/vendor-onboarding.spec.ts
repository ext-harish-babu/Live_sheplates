import { test, expect, type Page } from "@playwright/test";
import { creds, signIn } from "./helpers";

// A new vendor fills the onboarding form. ID proof, address proof and bank details are required: the application cannot be sent without them.
test.describe.configure({ mode: "serial" });

const pdf = (name: string) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") });
let page: Page;
test.beforeAll(async ({ browser }) => { page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage(); });
test.afterAll(async () => { await page.context().close(); });

test("steps 1 to 3 take the business, location and fulfilment", async () => {
  await signIn(page, "team", creds().freshVendor);
  await expect(page.getByText(/Vendor onboarding/)).toBeVisible({ timeout: 30_000 });
  await page.locator("#vendor-business-name-input").fill("ZZUI Fresh Kitchen");
  await page.getByPlaceholder("+91 98765 43210").fill("9876501234");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator("#vendor-store-address-input").fill("5 Test Lane, Ganapathy, Coimbatore 641006");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(/Fulfilment/).first()).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("#fssai-number-input")).toBeVisible();
});

test("the application is refused until ID proof, address proof and bank details are filled in, naming what is missing", async () => {
  await page.locator("#fssai-number-input").fill("12345678901234");
  await page.locator("#fssai-expiry-input").fill("2029-12-31");
  await page.locator("#fssai-file-input").setInputFiles(pdf("fssai.pdf"));
  const submit = page.getByRole("button", { name: /Submit|Send|Finish/i }).last();

  await submit.click();
  await expect(page.getByText(/ID number|Government ID/i).first()).toBeVisible();
  await expect(page.getByText(/Vendor application sent/i)).toHaveCount(0);

  // pick the Government ID tab, fill it in
  await page.locator("#govid-number-input").fill("123412341234");
  await page.locator("#govid-file-input").setInputFiles(pdf("id.pdf"));
  await submit.click();
  await expect(page.getByText(/Address proof/i).first()).toBeVisible();
  await expect(page.getByText(/Vendor application sent/i)).toHaveCount(0);

  await page.locator("#addressproof-file-input").setInputFiles(pdf("address.pdf"));
  await submit.click();
  await expect(page.getByText(/bank/i).first()).toBeVisible();
  await expect(page.getByText(/Vendor application sent/i)).toHaveCount(0);
});

test("with the bank details filled in, the application is sent", async () => {
  await page.locator("#bank-name-input").fill("Test Bank");
  await page.locator("#bank-account-input").fill("123456789012");
  await page.locator("#bank-ifsc-input").fill("HDFC0001234");
  await page.locator("#bank-file-input").setInputFiles(pdf("bank.pdf"));
  await page.getByRole("button", { name: /Submit|Send|Finish/i }).last().click();
  await expect(page.getByText(/Vendor application sent|sent to Operations/i).first()).toBeVisible({ timeout: 30_000 });
});
