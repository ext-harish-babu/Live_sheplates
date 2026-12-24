-- Zoho Books Phase 2: Billing Sync Outbox & Contact Mapping
-- Additive, idempotent, fail-closed (service_role only). Does not alter existing payments, orders, or invoices.

BEGIN;

-- 1. Prevents duplicate Zoho customer contacts across retries & webhook replays
CREATE TABLE IF NOT EXISTS public.zoho_contact_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheplates_entity_type text NOT NULL CHECK (sheplates_entity_type IN ('vendor', 'customer')),
  sheplates_entity_id uuid NOT NULL,
  contact_name text NOT NULL,
  contact_email text,
  gst_treatment text,
  gstin text,
  zoho_organization_id text NOT NULL,
  zoho_contact_id text NOT NULL,
  sync_mode text NOT NULL DEFAULT 'mock' CHECK (sync_mode IN ('mock', 'live')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (zoho_organization_id, sheplates_entity_type, sheplates_entity_id, sync_mode)
);

CREATE INDEX IF NOT EXISTS idx_zoho_contact_mappings_email
  ON public.zoho_contact_mappings (zoho_organization_id, lower(contact_email))
  WHERE contact_email IS NOT NULL;

ALTER TABLE public.zoho_contact_mappings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.zoho_contact_mappings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.zoho_contact_mappings TO service_role;

-- 2. Durable transactional outbox for verified billing synchronization (invoices + payments)
CREATE TABLE IF NOT EXISTS public.zoho_billing_sync_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  source_table text NOT NULL CHECK (
    source_table IN (
      'vendor_subscription_payments',
      'p0_vendor_payments',
      'orders',
      'payment_reversals',
      'vendor_settlement_statements'
    )
  ),
  source_record_id text NOT NULL,
  source_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  transaction_type text NOT NULL CHECK (
    transaction_type IN (
      'vendor_subscription',
      'p0_activation',
      'customer_order',
      'food_drop_order',
      'weekly_schedule_order',
      'customer_refund',
      'vendor_settlement'
    )
  ),
  sheplates_invoice_number text,
  sheplates_invoice_kind text CHECK (
    sheplates_invoice_kind IN (
      'bill_of_supply',
      'receipt',
      'tax_invoice',
      'section_9_5',
      'subscription_invoice',
      'p0_activation_invoice',
      'pending_approval'
    )
  ),
  razorpay_payment_id text,
  razorpay_order_id text,
  sheplates_entity_type text NOT NULL CHECK (sheplates_entity_type IN ('vendor', 'customer')),
  sheplates_entity_id uuid,
  zoho_organization_id text NOT NULL,
  zoho_contact_id text,
  zoho_invoice_id text,
  zoho_payment_id text,
  currency text NOT NULL DEFAULT 'INR',
  gross_amount_inr numeric(12,2) NOT NULL DEFAULT 0,
  platform_revenue_inr numeric(12,2) NOT NULL DEFAULT 0,
  vendor_payable_inr numeric(12,2) NOT NULL DEFAULT 0,
  tax_amount_inr numeric(12,2) NOT NULL DEFAULT 0,
  gst_mode text CHECK (gst_mode IN ('none', 'vendor', 'platform', 'platform_subscription')),
  sac_hsn_code text,
  payload_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_status text NOT NULL DEFAULT 'pending' CHECK (
    sync_status IN ('pending', 'awaiting_approval', 'processing', 'synced', 'failed', 'disabled')
  ),
  sync_mode text NOT NULL DEFAULT 'mock' CHECK (sync_mode IN ('mock', 'live')),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries integer NOT NULL DEFAULT 5 CHECK (max_retries >= 1),
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  last_error_code text,
  ambiguous_reference text,
  synced_at timestamptz,
  last_retried_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zoho_billing_sync_outbox_due
  ON public.zoho_billing_sync_outbox (sync_status, next_retry_at)
  WHERE sync_status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_zoho_billing_sync_outbox_source
  ON public.zoho_billing_sync_outbox (source_table, source_record_id);

CREATE INDEX IF NOT EXISTS idx_zoho_billing_sync_outbox_created
  ON public.zoho_billing_sync_outbox (created_at DESC);

ALTER TABLE public.zoho_billing_sync_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.zoho_billing_sync_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.zoho_billing_sync_outbox TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
