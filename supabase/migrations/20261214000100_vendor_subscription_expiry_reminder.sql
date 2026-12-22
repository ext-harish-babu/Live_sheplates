-- Automated Vendor Subscription Expiry Reminder & Renewal Tracking
-- Safe, idempotent migration: adds subscription validity columns, renewal change_type support, and deduped reminder log.

-- 1. Track subscription validity and renewal reminder state on public.vendors
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS subscription_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_renewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS subscription_reminder_sent_for_expiry timestamptz;

CREATE INDEX IF NOT EXISTS idx_vendors_subscription_expiry
  ON public.vendors (vendor_kind, operational_status, subscription_expires_at)
  WHERE subscription_expires_at IS NOT NULL;

-- Backfill initial validity for already-paid subscription vendors that do not have an expiry yet
WITH latest_paid AS (
  SELECT DISTINCT ON (vendor_id)
    vendor_id,
    paid_at,
    created_at
  FROM public.vendor_subscription_payments
  WHERE vendor_id IS NOT NULL
    AND status = 'paid'
  ORDER BY vendor_id, coalesce(paid_at, created_at) DESC
)
UPDATE public.vendors v
SET
  subscription_started_at = coalesce(v.subscription_started_at, lp.paid_at, lp.created_at),
  subscription_expires_at = coalesce(v.subscription_expires_at, coalesce(lp.paid_at, lp.created_at) + interval '1 month')
FROM latest_paid lp
WHERE v.id = lp.vendor_id
  AND v.vendor_kind = 'subscription'
  AND v.subscription_expires_at IS NULL;

-- Backfill for legacy paid active subscription vendors activated before vendor_subscription_payments rows existed
UPDATE public.vendors v
SET
  subscription_started_at = coalesce(v.subscription_started_at, v.activated_at, v.created_at),
  subscription_expires_at = coalesce(v.subscription_expires_at, coalesce(v.activated_at, v.created_at) + interval '1 month')
WHERE v.vendor_kind = 'subscription'
  AND v.operational_status = 'active'
  AND v.billing_status = 'paid'
  AND v.subscription_expires_at IS NULL
  AND v.plan_id IS NOT NULL;

-- 2. Extend vendor_subscription_payments & vendor_plan_changes for 'renewal'
ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS renewal_for_expires_at timestamptz;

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
        AND pg_get_constraintdef(oid) LIKE '%change_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendor_subscription_payments DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendor_subscription_payments
      ADD CONSTRAINT vendor_subscription_payments_change_type_check
      CHECK (change_type IN ('onboarding', 'upgrade', 'downgrade', 'renewal'));
  END IF;

  IF to_regclass('public.vendor_plan_changes') IS NOT NULL THEN
    FOR c IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.vendor_plan_changes'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%change_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.vendor_plan_changes DROP CONSTRAINT %I', c.conname);
    END LOOP;

    ALTER TABLE public.vendor_plan_changes
      ADD CONSTRAINT vendor_plan_changes_change_type_check
      CHECK (change_type IN ('onboarding', 'upgrade', 'downgrade', 'renewal'));
  END IF;
END $$;

-- 3. Dedicated reminder log with unique (vendor_id, expiry_date) to prevent duplicate cycle reminders
CREATE TABLE IF NOT EXISTS public.vendor_subscription_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES public.vendors(id) ON DELETE CASCADE,
  user_id uuid,
  plan_code text NOT NULL,
  expiry_at timestamptz NOT NULL,
  expiry_date date NOT NULL,
  days_remaining integer NOT NULL,
  renewal_amount_inr numeric(10, 2) NOT NULL,
  payment_link_id text,
  payment_link_url text,
  payment_reference text,
  email_sent boolean NOT NULL DEFAULT false,
  notification_sent boolean NOT NULL DEFAULT false,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_vendor_subscription_reminder_cycle UNIQUE (vendor_id, expiry_date)
);

CREATE INDEX IF NOT EXISTS idx_vendor_sub_reminders_vendor
  ON public.vendor_subscription_reminders (vendor_id, sent_at DESC);

ALTER TABLE public.vendor_subscription_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_subscription_reminders FROM anon, authenticated;
