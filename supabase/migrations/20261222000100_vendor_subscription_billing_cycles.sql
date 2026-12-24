-- Multi-Billing-Cycle Support for Vendor Subscriptions (Monthly, Quarterly, Half-Yearly, Yearly)
-- Backward-compatible & idempotent: preserves all existing plans, benefits, active vendors, and expiry dates.

-- 1. Extend public.vendor_plans with independent cycle pricing columns
ALTER TABLE public.vendor_plans
  ADD COLUMN IF NOT EXISTS quarterly_price numeric(12, 2),
  ADD COLUMN IF NOT EXISTS half_yearly_price numeric(12, 2),
  ADD COLUMN IF NOT EXISTS yearly_price numeric(12, 2);

-- Initialize missing cycle prices from existing monthly_price / annual_price without overwriting configured prices
UPDATE public.vendor_plans
SET
  quarterly_price = coalesce(quarterly_price, CASE WHEN monthly_price IS NOT NULL THEN round(monthly_price * 3, 2) ELSE NULL END),
  half_yearly_price = coalesce(half_yearly_price, CASE WHEN monthly_price IS NOT NULL THEN round(monthly_price * 6, 2) ELSE NULL END),
  yearly_price = coalesce(yearly_price, annual_price, CASE WHEN monthly_price IS NOT NULL THEN round(monthly_price * 12, 2) ELSE NULL END)
WHERE quarterly_price IS NULL
   OR half_yearly_price IS NULL
   OR yearly_price IS NULL;

-- 2. Extend public.vendors with billing_cycle, period_start, period_end, and subscription_amount_inr
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS period_start timestamptz,
  ADD COLUMN IF NOT EXISTS period_end timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_amount_inr numeric(10, 2);

DO $$
DECLARE
  c record;
BEGIN
  IF to_regclass('public.vendors') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendors'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%billing_cycle%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendors DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendors
      ADD CONSTRAINT vendors_billing_cycle_check
      CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly'));
  END IF;
END $$;

-- Backfill existing monthly subscriptions while preserving existing expiry timestamps
UPDATE public.vendors v
SET
  billing_cycle = coalesce(nullif(v.billing_cycle, ''), 'monthly'),
  period_start = coalesce(v.period_start, v.subscription_started_at),
  period_end = coalesce(v.period_end, v.subscription_expires_at)
WHERE v.vendor_kind = 'subscription'
  AND (
    (v.period_start IS NULL AND v.subscription_started_at IS NOT NULL)
    OR (v.period_end IS NULL AND v.subscription_expires_at IS NOT NULL)
  );

-- Backfill subscription_amount_inr from latest paid payment where missing
WITH latest_paid AS (
  SELECT DISTINCT ON (vendor_id)
    vendor_id,
    total_amount_inr
  FROM public.vendor_subscription_payments
  WHERE vendor_id IS NOT NULL
    AND status = 'paid'
  ORDER BY vendor_id, coalesce(paid_at, created_at) DESC
)
UPDATE public.vendors v
SET subscription_amount_inr = lp.total_amount_inr
FROM latest_paid lp
WHERE v.id = lp.vendor_id
  AND v.subscription_amount_inr IS NULL;

CREATE INDEX IF NOT EXISTS idx_vendors_billing_cycle_period_end
  ON public.vendors (vendor_kind, billing_cycle, period_end)
  WHERE vendor_kind = 'subscription';

-- 3. Extend public.vendor_onboarding_drafts with billing_cycle
ALTER TABLE public.vendor_onboarding_drafts
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly';

DO $$
DECLARE
  c record;
BEGIN
  IF to_regclass('public.vendor_onboarding_drafts') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendor_onboarding_drafts'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%billing_cycle%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendor_onboarding_drafts DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendor_onboarding_drafts
      ADD CONSTRAINT vendor_onboarding_drafts_billing_cycle_check
      CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly'));
  END IF;
END $$;

-- 4. Extend public.vendor_subscription_payments with billing_cycle, period_start, period_end
ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS period_start timestamptz,
  ADD COLUMN IF NOT EXISTS period_end timestamptz;

DO $$
DECLARE
  c record;
BEGIN
  IF to_regclass('public.vendor_subscription_payments') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendor_subscription_payments'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%billing_cycle%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendor_subscription_payments DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendor_subscription_payments
      ADD CONSTRAINT vendor_subscription_payments_billing_cycle_check
      CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly'));
  END IF;
END $$;

-- 5. Extend public.vendor_plan_changes & public.vendor_subscription_reminders with billing_cycle
ALTER TABLE public.vendor_plan_changes
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly';

ALTER TABLE public.vendor_subscription_reminders
  ADD COLUMN IF NOT EXISTS billing_cycle text NOT NULL DEFAULT 'monthly';
