import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFile(path.join(root, file), "utf8");

async function loadTsModule(relPath, replacements = {}) {
  let source = await read(relPath);
  for (const [target, url] of Object.entries(replacements)) {
    source = source.replaceAll(`"${target}"`, JSON.stringify(url)).replaceAll(`'${target}'`, JSON.stringify(url));
  }
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`;
}

async function loadHsnModules() {
  const dataUrl = await loadTsModule("lib/hsn-directory-data.ts");
  const hsnUrl = await loadTsModule("lib/hsn-directory.ts", {
    "./hsn-directory-data.ts": dataUrl,
  });
  const foodUrl = await loadTsModule("lib/food-type.ts");
  const descUrl = await loadTsModule("lib/product-description.ts");
  const catUrl = await loadTsModule("lib/catalogue-import.ts", {
    "./food-type.ts": foodUrl,
    "./product-description.ts": descUrl,
  });
  const invUrl = await loadTsModule("lib/invoice.ts");

  const [dataMod, hsnMod, catMod, invMod] = await Promise.all([
    import(dataUrl),
    import(hsnUrl),
    import(catUrl),
    import(invUrl),
  ]);
  return { ...dataMod, ...hsnMod, ...catMod, ...invMod };
}

test("HSN directory dataset loads GST entries and preserves leading zeros", async () => {
  const { HSN_DIRECTORY_ENTRIES, normalizeHsnCodePreserveZeros } = await loadHsnModules();
  assert.ok(HSN_DIRECTORY_ENTRIES.length > 1700, "loads all active official GST schedule entries");
  const eggs = HSN_DIRECTORY_ENTRIES.find((e) => e.id === "Nil rate:28");
  assert.equal(eggs.primaryCode, "0407");
  assert.equal(eggs.igstRate, 0);

  assert.equal(normalizeHsnCodePreserveZeros("0407"), "0407");
  assert.equal(normalizeHsnCodePreserveZeros("04 01"), "0401");
  assert.equal(normalizeHsnCodePreserveZeros("00407"), "00407");
  assert.equal(normalizeHsnCodePreserveZeros("123"), null);
});

test("Home Chefs auto-populate SAC 996331 for meals and weekly plans", async () => {
  const { lookupHsnDirectory, HOME_CHEF_DEFAULT_HSN, HOME_CHEF_DEFAULT_GST_RATE } = await loadHsnModules();
  const meal = lookupHsnDirectory({
    vendorType: "Home Chef",
    category: "Home food",
    productName: "Chicken Biryani Full Meal",
  });
  assert.equal(meal.status, "matched");
  assert.equal(meal.source, "home_chef_default");
  assert.equal(meal.hsnCode, HOME_CHEF_DEFAULT_HSN);
  assert.equal(meal.gstRate, HOME_CHEF_DEFAULT_GST_RATE);

  const weekly = lookupHsnDirectory({
    vendorType: "Home Chef",
    category: "Home food",
    productName: "Veg lunch plan",
    isWeeklyPlan: true,
  });
  assert.equal(weekly.status, "matched");
  assert.equal(weekly.hsnCode, "996331");
  assert.equal(weekly.gstRate, 5);
});

test("Home Bakers and other categories resolve product-specific HSN codes and rates accurately", async () => {
  const { lookupHsnDirectory } = await loadHsnModules();

  const cake = lookupHsnDirectory({ vendorType: "Home Baker", category: "Bakery", productName: "Chocolate Truffle Cake" });
  assert.equal(cake.hsnCode, "1905");
  assert.equal(cake.gstRate, 18);

  const plainBread = lookupHsnDirectory({ vendorType: "Home Baker", category: "Bakery", productName: "Sourdough White Bread Loaf" });
  assert.equal(plainBread.hsnCode, "1905");
  assert.equal(plainBread.gstRate, 0);

  const rusk = lookupHsnDirectory({ vendorType: "Home Baker", category: "Bakery", productName: "Crispy Milk Rusks" });
  assert.equal(rusk.hsnCode, "19054000");
  assert.equal(rusk.gstRate, 5);

  const eggs = lookupHsnDirectory({ vendorType: "Egg Shop", category: "Eggs", productName: "Country Brown Eggs (Tray of 12)" });
  assert.equal(eggs.hsnCode, "0407");
  assert.equal(eggs.gstRate, 0);

  const freshMilk = lookupHsnDirectory({ vendorType: "Other", category: "Milk & dairy", productName: "Fresh Farm Cow Milk" });
  assert.equal(freshMilk.hsnCode, "0401");
  assert.equal(freshMilk.gstRate, 0);

  const ghee = lookupHsnDirectory({ vendorType: "Other", category: "Milk & dairy", productName: "A2 Cow Ghee" });
  assert.equal(ghee.hsnCode, "0405");
  assert.equal(ghee.gstRate, 12);

  const batter = lookupHsnDirectory({ vendorType: "Snacks & Sweets", category: "Snacks", productName: "Idli Dosa Batter" });
  assert.equal(batter.hsnCode, "2106");
  assert.equal(batter.gstRate, 5);

  const dal = lookupHsnDirectory({ vendorType: "Rice & staples", category: "Rice & staples", productName: "Unpolished Toor Dal" });
  assert.equal(dal.hsnCode, "0713");
  assert.equal(dal.gstRate, 5);

  const potatoes = lookupHsnDirectory({ vendorType: "Vegetable Shop", category: "Vegetables", productName: "Fresh Potatoes 1 kg" });
  assert.equal(potatoes.hsnCode, "0701");
  assert.equal(potatoes.gstRate, 0);

  const coffee = lookupHsnDirectory({ vendorType: "Premium & Artisanal", category: "Groceries", productName: "Roasted Filter Coffee Powder" });
  assert.equal(coffee.hsnCode, "0901");
  assert.equal(coffee.gstRate, 5);
});

test("Directory returns no_reliable_match instead of guessing wrong HSN codes or GST rates", async () => {
  const { lookupHsnDirectory, enrichCatalogueItemsWithHsn } = await loadHsnModules();
  const unknown = lookupHsnDirectory({
    vendorType: "Home Baker",
    category: "Bakery",
    productName: "Festive Surprise Gift Voucher",
  });
  assert.equal(unknown.status, "no_reliable_match");
  assert.equal(unknown.hsnCode, null);
  assert.equal(unknown.gstRate, null);

  const enriched = enrichCatalogueItemsWithHsn(
    [
      { name: "Festive Surprise Gift Voucher", category: "Bakery", hsnCode: null, gstRate: null },
      { name: "Chocolate Cake", category: "Bakery", hsnCode: "21069099", gstRate: 12 },
    ],
    { vendorType: "Home Baker" },
  );
  assert.equal(enriched[0].hsnCode, null);
  assert.equal(enriched[0].gstRate, null);
  assert.equal(enriched[0].hsnSource, "none");

  // Manually entered HSN code & rate are never overwritten during subsequent Directory lookups
  assert.equal(enriched[1].hsnCode, "21069099");
  assert.equal(enriched[1].gstRate, 12);
  assert.equal(enriched[1].hsnSource, "manual");
});

test("Search Directory supports leading-zero code lookup and keyword search", async () => {
  const { searchHsnDirectory } = await loadHsnModules();
  const byCode = searchHsnDirectory("0407");
  assert.ok(byCode.some((e) => e.primaryCode === "0407"));
  const bySac = searchHsnDirectory("996331");
  assert.ok(bySac.some((e) => e.primaryCode === "996331"));
  const byWord = searchHsnDirectory("pappad");
  assert.ok(byWord.some((e) => e.primaryCode === "1905" && e.igstRate === 0));
});

test("Product GST validation and customer invoices preserve leading zeros and stored HSN codes", async () => {
  const { validateProductGstFields, buildCustomerInvoice } = await loadHsnModules();
  const registeredValid = validateProductGstFields({ gstRegistered: true, hsnCode: "0407", gstRate: 0 });
  assert.equal(registeredValid.ok, true);
  assert.equal(registeredValid.hsnCode, "0407");
  assert.equal(registeredValid.gstRate, 0);

  const registeredMissing = validateProductGstFields({ gstRegistered: true, hsnCode: "", gstRate: null });
  assert.equal(registeredMissing.ok, false);

  const unregisteredOptional = validateProductGstFields({ gstRegistered: false, hsnCode: "", gstRate: "" });
  assert.equal(unregisteredOptional.ok, true);
  assert.equal(unregisteredOptional.hsnCode, null);
  assert.equal(unregisteredOptional.gstRate, null);

  const invoice = buildCustomerInvoice({
    invoiceNo: "INV/2026-27/000001",
    issuedOn: "2026-12-15",
    order: {
      id: "ord-1",
      orderNumber: "SHP-1001",
      subtotal: 96,
      gstRate: 0,
      gstAmount: 0,
      deliveryFee: 0,
      discountAmount: 0,
      totalAmount: 96,
      gstMode: "vendor",
    },
    items: [{ name: "Brown Eggs", quantity: 1, unit: "pack", price: 96, hsnCode: "0407" }],
    vendor: { id: "v-1", name: "Farm Fresh", category: "Groceries" },
    customer: { name: "Test Customer" },
  });
  assert.equal(invoice.hsn, "0407");
});

test("UI, API routes, and weekly menu integrate HSN Directory without overwriting manual edits", async () => {
  const [v3, weekly, apiDir, apiImport, invServer] = await Promise.all([
    read("components/sheplates-v3.tsx"),
    read("components/weekly-menu.tsx"),
    read("app/api/hsn-directory/route.ts"),
    read("app/api/catalogue-import/route.ts"),
    read("lib/invoice-server.ts"),
  ]);

  assert.match(v3, /hsnManuallyEdited/);
  assert.match(v3, /lookupHsnDirectory/);
  assert.match(v3, /searchHsnDirectory/);
  assert.match(v3, /enrichCatalogueItemsWithHsn/);
  assert.match(weekly, /HOME_CHEF_DEFAULT_HSN/);
  assert.match(weekly, /planHsnManuallyEdited/);
  assert.match(apiDir, /lookupHsnDirectory/);
  assert.match(apiImport, /enrichCatalogueItemsWithHsn/);
  assert.match(invServer, /hsn_code/);
});
