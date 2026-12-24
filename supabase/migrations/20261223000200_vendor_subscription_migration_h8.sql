-- Task H8: Existing Monthly Vendor Subscription Migration & Operations Date Verification
-- Safe, idempotent & non-destructive: creates review/dry-run audit tracking without overwriting existing dates or assigning arbitrary dates.

-- 1. Track subscription date verification status on vendors so vendors awaiting verification are never expired or hidden
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS subscription_date_verification_status text NOT NULL DEFAULT 'not_applicable';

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
        AND pg_get_constraintdef(oid) LIKE '%subscription_date_verification_status%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendors DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendors
      ADD CONSTRAINT vendors_sub_date_verification_status_check
      CHECK (subscription_date_verification_status IN ('not_applicable', 'verified', 'pending_review', 'incomplete_payment_record'));
  END IF;
END $$;

-- 2. Dedicated Operations review table for Existing Monthly Vendor Subscription Migration
CREATE TABLE IF NOT EXISTS public.vendor_subscription_migration_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL UNIQUE REFERENCES public.vendors(id) ON DELETE CASCADE,
  billing_cycle text NOT NULL DEFAULT 'monthly',
  plan_code text,
  last_payment_id uuid,
  last_successful_payment_at timestamptz,
  existing_period_start timestamptz,
  existing_period_end timestamptz,
  proposed_period_start timestamptz,
  proposed_period_end timestamptz,
  confirmed_period_start timestamptz,
  confirmed_period_end timestamptz,
  operations_status text NOT NULL DEFAULT 'pending_review'
    CHECK (operations_status IN ('verified', 'pending_review', 'incomplete_payment_record', 'confirmed')),
  incomplete_reason text,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  vendor_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vendor_sub_migration_status
  ON public.vendor_subscription_migration_reviews (operations_status, updated_at DESC);

ALTER TABLE public.vendor_subscription_migration_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_subscription_migration_reviews FROM anon, authenticated;

-- 3. Repeatable dry-run population into vendor_subscription_migration_reviews ONLY (does not mutate vendors or payment history)
WITH latest_paid AS (
  SELECT DISTINCT ON (vendor_id)
    vendor_id,
    id AS payment_id,
    coalesce(paid_at, created_at) AS paid_ts,
    plan_code
  FROM public.vendor_subscription_payments
  WHERE vendor_id IS NOT NULL
    AND status = 'paid'
  ORDER BY vendor_id, coalesce(paid_at, created_at) DESC
),
monthly_paying AS (
  SELECT
    v.id AS vendor_id,
    coalesce(nullif(v.billing_cycle, ''), 'monthly') AS billing_cycle,
    coalesce(lp.plan_code, vp.code) AS plan_code,
    lp.payment_id AS last_payment_id,
    lp.paid_ts AS last_successful_payment_at,
    coalesce(v.period_start, v.subscription_started_at) AS existing_period_start,
    coalesce(v.period_end, v.subscription_expires_at) AS existing_period_end
  FROM public.vendors v
  LEFT JOIN public.vendor_plans vp ON vp.id = v.plan_id
  LEFT JOIN latest_paid lp ON lp.vendor_id = v.id
  WHERE v.vendor_kind = 'subscription'
    AND coalesce(nullif(v.billing_cycle, ''), 'monthly') = 'monthly'
    AND (
      v.billing_status = 'paid'
      OR v.operational_status = 'active'
      OR lp.payment_id IS NOT NULL
    )
)
INSERT INTO public.vendor_subscription_migration_reviews (
  vendor_id,
  billing_cycle,
  plan_code,
  last_payment_id,
  last_successful_payment_at,
  existing_period_start,
  existing_period_end,
  proposed_period_start,
  proposed_period_end,
  operations_status,
  incomplete_reason
)
SELECT
  mp.vendor_id,
  mp.billing_cycle,
  mp.plan_code,
  mp.last_payment_id,
  mp.last_successful_payment_at,
  mp.existing_period_start,
  mp.existing_period_end,
  CASE
    WHEN mp.existing_period_start IS NOT NULL AND mp.existing_period_end IS NOT NULL THEN mp.existing_period_start
    WHEN mp.last_successful_payment_at IS NOT NULL THEN mp.last_successful_payment_at
    ELSE NULL
  END AS proposed_period_start,
  CASE
    WHEN mp.existing_period_start IS NOT NULL AND mp.existing_period_end IS NOT NULL THEN mp.existing_period_end
    WHEN mp.last_successful_payment_at IS NOT NULL THEN mp.last_successful_payment_at + interval '1 month'
    ELSE NULL
  END AS proposed_period_end,
  CASE
    WHEN mp.existing_period_start IS NOT NULL AND mp.existing_period_end IS NOT NULL THEN 'verified'
    WHEN mp.last_successful_payment_at IS NOT NULL THEN 'pending_review'
    ELSE 'incomplete_payment_record'
  END AS operations_status,
  CASE
    WHEN mp.existing_period_start IS NOT NULL AND mp.existing_period_end IS NOT NULL THEN NULL
    WHEN mp.last_successful_payment_at IS NOT NULL THEN NULL
    ELSE 'Missing or incomplete successful payment record — manual verification required by Operations'
  END AS incomplete_reason
FROM monthly_paying mp
ON CONFLICT (vendor_id) DO NOTHING;

-- Scope enforce_vendor_activation_gate() to only fire when gated activation/visibility/open flags change,
-- so updating subscription metadata (e.g. subscription_date_verification_status / period_start / period_end)
-- on legacy active vendor rows does not fail if their onboarding_status was never backfilled.
CREATE OR REPLACE FUNCTION public.enforce_vendor_activation_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW.vendor_kind = 'subscription'
     AND (
       NEW.operational_status IS DISTINCT FROM OLD.operational_status
       OR NEW.marketplace_visible IS DISTINCT FROM OLD.marketplace_visible
       OR NEW.store_open_today IS DISTINCT FROM OLD.store_open_today
       OR NEW.onboarding_status IS DISTINCT FROM OLD.onboarding_status
     ) THEN
    IF (NEW.operational_status = 'active' OR NEW.marketplace_visible IS TRUE OR NEW.store_open_today IS TRUE)
       AND coalesce(NEW.onboarding_status, '') NOT IN ('active', 'live') THEN
      RAISE EXCEPTION 'Store cannot be activated, made visible, or opened until Operations completes final activation.';
    END IF;
    IF NEW.store_open_today IS TRUE AND NEW.verification_status <> 'verified' THEN
      RAISE EXCEPTION 'Store cannot be opened until verification is approved.';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

-- Flag vendors without confirmed period dates as pending_review / incomplete_payment_record without altering existing dates
UPDATE public.vendors v
SET subscription_date_verification_status = r.operations_status
FROM public.vendor_subscription_migration_reviews r
WHERE v.id = r.vendor_id
  AND v.subscription_date_verification_status = 'not_applicable'
  AND r.operations_status IN ('verified', 'pending_review', 'incomplete_payment_record');
