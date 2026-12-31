-- Update the plan catalogue only. Existing payments retain their recorded amounts.
UPDATE public.vendor_plans AS plan
SET monthly_price = prices.monthly,
    quarterly_price = prices.quarterly,
    half_yearly_price = prices.half_yearly,
    yearly_price = prices.yearly,
    annual_price = prices.yearly
FROM (VALUES
  ('taster', 499, 1349, 2399, 3999),
  ('crave',  699, 1799, 3299, 5799),
  ('thrive', 799, 2099, 3799, 6699),
  ('crown',  999, 2599, 4699, 8299)
) AS prices(code, monthly, quarterly, half_yearly, yearly)
WHERE plan.code = prices.code;
