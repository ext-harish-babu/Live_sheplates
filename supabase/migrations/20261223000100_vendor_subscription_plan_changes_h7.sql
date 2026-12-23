-- Task H7: Subscription Plan & Billing Cycle Changes + Scheduled Activation Support
-- Safe, idempotent, backward-compatible migration.

-- 1. Extend public.vendor_plan_changes with cycle tracking, adjustments, payment ref, and scheduled period dates
ALTER TABLE public.vendor_plan_changes
  ADD COLUMN IF NOT EXISTS previous_billing_cycle text DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS new_billing_cycle text DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS adjustment_amount numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_reference text,
  ADD COLUMN IF NOT EXISTS scheduled_period_start timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_period_end timestamptz,
  ADD COLUMN IF NOT EXISTS applied_at timestamptz;

DO $$
DECLARE
  c record;
BEGIN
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
      CHECK (change_type IN ('onboarding', 'upgrade', 'downgrade', 'renewal', 'cycle_change'));
  END IF;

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
      CHECK (change_type IN ('onboarding', 'upgrade', 'downgrade', 'renewal', 'cycle_change'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_vendor_plan_changes_vendor_status
  ON public.vendor_plan_changes (vendor_id, status, effective_from);

-- 2. Extend public.vendor_subscription_payments with previous_billing_cycle & adjustment_amount
ALTER TABLE public.vendor_subscription_payments
  ADD COLUMN IF NOT EXISTS previous_billing_cycle text,
  ADD COLUMN IF NOT EXISTS adjustment_amount numeric(10, 2) NOT NULL DEFAULT 0;

-- 3. Track currently scheduled upcoming plan/cycle change on public.vendors
ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS scheduled_plan_code text,
  ADD COLUMN IF NOT EXISTS scheduled_billing_cycle text,
  ADD COLUMN IF NOT EXISTS scheduled_effective_date timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_period_end timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_change_type text;
