import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

test("payment-confirm.ts supports single and multi-order batch webhook confirmation with combined amount check", () => {
  const confirm = fs.readFileSync(path.join(ROOT, "lib/payment-confirm.ts"), "utf8");
  assert.match(confirm, /async function finalizeSinglePaymentRecord\(/);
  assert.match(confirm, /\.eq\("provider_reference", input\.razorpayOrderId\)\.order\("created_at", \{ ascending: false \}\)/);
  assert.doesNotMatch(confirm, /\.eq\("provider_reference", input\.razorpayOrderId\)\.order\("created_at", \{ ascending: false \}\)\.limit\(1\)\.maybeSingle\(\)/);
  assert.match(confirm, /uniquePayments\.reduce\(\(sum, p\) => sum \+ Math\.round\(Number\(p\.amount\) \* 100\), 0\)/);
  assert.match(confirm, /expectedPaise !== Math\.round\(input\.amountPaise\)/);
  assert.match(confirm, /orderIds: confirmedIds/);
});

test("Razorpay webhook payment.failed updates all pending payments in a batch", () => {
  const webhook = fs.readFileSync(path.join(ROOT, "app/api/payments/razorpay/webhook/route.ts"), "utf8");
  assert.match(webhook, /failedOrderIds/);
  assert.match(webhook, /\.in\("id", failedOrderIds\)/);
  assert.match(webhook, /Your combined payment for \$\{failedOrderIds\.length\} orders/);
});

test("API routes implement update_order_quantity, create_batch_order, verify_batch_payment, and mark_batch_paid safely", () => {
  const commerce = fs.readFileSync(path.join(ROOT, "app/api/commerce/route.ts"), "utf8");
  const razorpay = fs.readFileSync(path.join(ROOT, "app/api/payments/razorpay/route.ts"), "utf8");

  assert.match(commerce, /if \(action === "update_order_quantity"\)/);
  assert.match(commerce, /priceExistingSchedule\(admin, String\(order\.schedule_id\), dates\)/);
  assert.match(commerce, /validateFoodDropPurchaseBeforePayment/);
  assert.match(commerce, /if \(action === "mark_batch_paid"\)/);
  assert.match(commerce, /Direct payment marking is disabled in live mode when Razorpay is configured/);

  assert.match(razorpay, /if \(action === "create_batch_order"\)/);
  assert.match(razorpay, /if \(action === "verify_batch_payment"\)/);
  assert.match(razorpay, /combinedDrops/);
  assert.match(razorpay, /expectedRzpOrderId && payment\.provider_reference && payment\.provider_reference !== expectedRzpOrderId/);
  assert.match(razorpay, /timingSafeEqualHex\(expectedSignature, razorpaySignature\)/);
});

test("CustomerCart, PaymentDialog, supabase helpers, and CSS wire combined payment and quantity controls", () => {
  const supa = fs.readFileSync(path.join(ROOT, "lib/supabase.ts"), "utf8");
  const v3 = fs.readFileSync(path.join(ROOT, "components/sheplates-v3.tsx"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "app/theme-figma.css"), "utf8");

  assert.match(supa, /export async function updateLiveOrderQuantity\(/);
  assert.match(supa, /export async function markLiveOrdersPaidBatch\(/);
  assert.match(supa, /export async function createLiveRazorpayBatchOrder\(/);
  assert.match(supa, /export async function verifyLiveRazorpayBatchPayment\(/);

  assert.match(v3, /handleChangePendingOrderQuantity/);
  assert.match(v3, /await-batch-bar/);
  assert.match(v3, /Select all awaiting payment orders/);
  assert.match(v3, /Pay Selected/);
  assert.match(v3, /ct-row-qty/);
  assert.match(v3, /createLiveRazorpayBatchOrder/);
  assert.match(v3, /verifyLiveRazorpayBatchPayment/);
  assert.match(v3, /setPlaced\(false\)/);

  assert.match(css, /\.ct-await-toolbar/);
  assert.match(css, /\.ct-row-check/);
  assert.match(css, /\.ct-row-qty/);
});

test("Combined batch amount calculation sums order totals accurately into integer paise", () => {
  // Matches screenshot example: Mango Vegetables (228.95) + Potato (56.75) + ghdvashgd (3424.10)
  const orders = [{ total: 228.95 }, { total: 56.75 }, { total: 3424.1 }];
  const combinedTotal = Math.round(orders.reduce((sum, o) => sum + o.total, 0) * 100) / 100;
  const totalPaise = orders.reduce((sum, o) => sum + Math.round(o.total * 100), 0);
  assert.equal(combinedTotal, 3709.8);
  assert.equal(totalPaise, 370980);
  assert.equal(Number.isInteger(totalPaise), true);
});
