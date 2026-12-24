-- Zoho Books Phase 3: Live Draft Invoice Sync & Dual Invoice Numbering
-- Additive, idempotent, service_role-only. Keeps mock and live sync records completely separate.

BEGIN;

ALTER TABLE public.zoho_billing_sync_outbox
  ADD COLUMN IF NOT EXISTS zoho_invoice_number text,
  ADD COLUMN IF NOT EXISTS zoho_invoice_status text,
  ADD COLUMN IF NOT EXISTS zoho_invoice_url text,
  ADD COLUMN IF NOT EXISTS last_sync_error text,
  ADD COLUMN IF NOT EXISTS processing_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

-- Allow mock and live sync records for the same source invoice/payment to coexist cleanly
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.zoho_billing_sync_outbox'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) LIKE '%idempotency_key%'
      AND pg_get_constraintdef(oid) NOT LIKE '%sync_mode%'
  LOOP
    EXECUTE format('ALTER TABLE public.zoho_billing_sync_outbox DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.zoho_billing_sync_outbox'::regclass
      AND conname = 'zoho_billing_sync_outbox_idempotency_mode_key'
  ) THEN
    ALTER TABLE public.zoho_billing_sync_outbox
      ADD CONSTRAINT zoho_billing_sync_outbox_idempotency_mode_key
      UNIQUE (idempotency_key, sync_mode);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_zoho_billing_sync_outbox_mode_status
  ON public.zoho_billing_sync_outbox (sync_mode, sync_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_zoho_billing_sync_outbox_zoho_invoice_number
  ON public.zoho_billing_sync_outbox (zoho_invoice_number)
  WHERE zoho_invoice_number IS NOT NULL;

NOTIFY pgrst, 'reload schema';

COMMIT;
