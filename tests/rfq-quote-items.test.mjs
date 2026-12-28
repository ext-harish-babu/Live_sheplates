import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const rfqLib = await readFile(new URL("../lib/rfq.ts", import.meta.url), "utf8");
const liveRfqUi = await readFile(new URL("../components/rfq/live-rfq.tsx", import.meta.url), "utf8");
const schemaSql = await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");

test("loadCustomerQuoteItems uses the secured customer_quote_items RPC and never leaks vendor base prices", () => {
  assert.match(rfqLib, /export type RfqQuoteItem\s*=/);
  assert.match(rfqLib, /export async function loadCustomerQuoteItems\(quoteId:\s*string\): Promise<RfqQuoteItem\[]>/);
  assert.match(rfqLib, /rpc\("customer_quote_items",\s*\{\s*target_quote:\s*quoteId\s*\}\)/);
  assert.match(rfqLib, /row\.customer_unit_price/);
  assert.doesNotMatch(
    rfqLib.slice(rfqLib.indexOf("loadCustomerQuoteItems"), rfqLib.indexOf("export async function acceptQuote")),
    /vendor_unit_price/,
  );

  // Confirm DB RPC keeps raw vendor prices sealed and restricts to owning customer + non-draft quotes
  const rpcBlock = schemaSql.slice(
    schemaSql.indexOf("create or replace function public.customer_quote_items"),
    schemaSql.indexOf("grant execute on function public.customer_quote_items"),
  );
  assert.match(rpcBlock, /r\.customer_id=auth\.uid\(\)/);
  assert.match(rpcBlock, /q\.status<>'draft'/);
  assert.match(rpcBlock, /operations_markup_percent/);
});

test("Customer My quotations UI lets customers inspect vendor-quoted products, quantities, unit prices, and totals", () => {
  assert.match(liveRfqUi, /loadCustomerQuoteItems/);
  assert.match(liveRfqUi, /View products &amp; prices|View products & prices/);
  assert.match(liveRfqUi, /Hide products &amp; prices|Hide products & prices/);
  assert.match(liveRfqUi, /data-testid="quote-items-panel"/);
  assert.match(liveRfqUi, /Not available/);
  assert.match(liveRfqUi, /Unit price/);
  assert.match(liveRfqUi, /Items subtotal:/);
  assert.match(liveRfqUi, /setExpandedQuotes\(\(prev\) => \(\{ \.\.\.prev, \[q\.id\]: true \}\)\); void fetchQuoteItems\(q\.id\);/);
});
