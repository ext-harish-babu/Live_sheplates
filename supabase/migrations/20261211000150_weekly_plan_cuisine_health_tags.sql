-- Cuisine & Health Tags for Home Chef Weekly Plans (ordered after ticket chat)
-- Non-destructive additive migration safe to run multiple times.

ALTER TABLE public.home_menu_days
  ADD COLUMN IF NOT EXISTS cuisine_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS health_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS health_tags_status text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS health_tags_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS health_tags_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS health_tags_review_note text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'home_menu_days_health_tags_status_check'
  ) THEN
    ALTER TABLE public.home_menu_days DROP CONSTRAINT home_menu_days_health_tags_status_check;
  END IF;
  ALTER TABLE public.home_menu_days
    ADD CONSTRAINT home_menu_days_health_tags_status_check
    CHECK (health_tags_status IN ('unverified', 'pending_review', 'verified', 'rejected'));
END $$;

ALTER TABLE public.vendor_menu_items
  ADD COLUMN IF NOT EXISTS cuisine_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS health_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS health_tags_status text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS health_tags_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS health_tags_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS health_tags_review_note text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vendor_menu_items_health_tags_status_check'
  ) THEN
    ALTER TABLE public.vendor_menu_items DROP CONSTRAINT vendor_menu_items_health_tags_status_check;
  END IF;
  ALTER TABLE public.vendor_menu_items
    ADD CONSTRAINT vendor_menu_items_health_tags_status_check
    CHECK (health_tags_status IN ('unverified', 'pending_review', 'verified', 'rejected'));
END $$;

-- Enforce that vendors cannot self-verify health claims (especially Diabetic Friendly / Renal-Friendly)
CREATE OR REPLACE FUNCTION public.enforce_weekly_health_tags_verification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  is_staff boolean := auth.uid() IS NOT NULL AND public.current_app_role() IN ('operations', 'admin');
BEGIN
  IF cardinality(coalesce(NEW.health_tags, '{}')) = 0 THEN
    NEW.health_tags_status := 'unverified';
    NEW.health_tags_reviewed_by := NULL;
    NEW.health_tags_reviewed_at := NULL;
    NEW.health_tags_review_note := NULL;
    RETURN NEW;
  END IF;

  IF NOT is_staff THEN
    IF TG_OP = 'INSERT' OR NEW.health_tags IS DISTINCT FROM OLD.health_tags THEN
      NEW.health_tags_status := 'pending_review';
      NEW.health_tags_reviewed_by := NULL;
      NEW.health_tags_reviewed_at := NULL;
      NEW.health_tags_review_note := NULL;
    ELSIF NEW.health_tags_status = 'verified' AND coalesce(OLD.health_tags_status, 'unverified') <> 'verified' THEN
      NEW.health_tags_status := 'pending_review';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_home_menu_days_health_tags_guard ON public.home_menu_days;
CREATE TRIGGER trg_home_menu_days_health_tags_guard
  BEFORE INSERT OR UPDATE ON public.home_menu_days
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_weekly_health_tags_verification();

DROP TRIGGER IF EXISTS trg_vendor_menu_items_health_tags_guard ON public.vendor_menu_items;
CREATE TRIGGER trg_vendor_menu_items_health_tags_guard
  BEFORE INSERT OR UPDATE ON public.vendor_menu_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_weekly_health_tags_verification();

-- Operations/Admin RPC to verify or reject health tag claims on a weekly meal plan
CREATE OR REPLACE FUNCTION public.review_weekly_plan_health_tags(
  target_vendor uuid,
  target_meal text,
  target_diet text,
  decision text,
  review_note text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  actor uuid := auth.uid();
  v_owner uuid;
  v_name text;
  plan_title text;
  existing_health text[];
BEGIN
  IF public.current_app_role() NOT IN ('operations', 'admin') THEN
    RAISE EXCEPTION 'Only Operations or Admin can review weekly plan health tags';
  END IF;
  IF target_meal NOT IN ('breakfast', 'lunch', 'dinner') OR target_diet NOT IN ('veg', 'non_veg') THEN
    RAISE EXCEPTION 'Invalid meal or diet plan';
  END IF;
  IF decision NOT IN ('verified', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be verified or rejected';
  END IF;
  IF decision = 'rejected' AND length(trim(coalesce(review_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Enter clear remarks explaining why the health tags were rejected';
  END IF;

  SELECT owner_id, name INTO v_owner, v_name FROM public.vendors WHERE id = target_vendor;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Vendor not found';
  END IF;

  SELECT coalesce(max(health_tags), '{}') INTO existing_health
  FROM public.home_menu_days
  WHERE vendor_id = target_vendor AND meal = target_meal AND diet = target_diet;

  IF cardinality(existing_health) = 0 THEN
    RAISE EXCEPTION 'No health tags found on this weekly plan to review';
  END IF;

  UPDATE public.home_menu_days
  SET health_tags_status = decision,
      health_tags_reviewed_by = actor,
      health_tags_reviewed_at = now(),
      health_tags_review_note = review_note,
      updated_at = now()
  WHERE vendor_id = target_vendor AND meal = target_meal AND diet = target_diet;

  plan_title := CASE WHEN target_diet = 'veg' THEN 'Veg' ELSE 'Non-veg' END || ' ' || target_meal || ' plan';

  UPDATE public.vendor_menu_items
  SET health_tags_status = decision,
      health_tags_reviewed_by = actor,
      health_tags_reviewed_at = now(),
      health_tags_review_note = review_note,
      updated_at = now()
  WHERE vendor_id = target_vendor AND lower(trim(name)) = lower(plan_title);

  INSERT INTO public.notifications(recipient_id, kind, title, body, entity_type, entity_id)
  VALUES(
    v_owner,
    'vendor_verification',
    CASE WHEN decision = 'verified' THEN 'Weekly plan health tags verified' ELSE 'Weekly plan health tags rejected' END,
    CASE WHEN decision = 'verified'
      THEN format('Health tags (%s) on %s were reviewed and approved by Operations.', array_to_string(existing_health, ', '), plan_title)
      ELSE format('Health tags (%s) on %s were rejected: %s', array_to_string(existing_health, ', '), plan_title, review_note)
    END,
    'vendor',
    target_vendor::text
  );

  INSERT INTO public.audit_logs(actor_id, actor_role, action, entity_type, entity_id, after_data)
  VALUES(
    actor,
    public.current_app_role(),
    'weekly_plan_health_tags_review',
    'vendor',
    target_vendor::text,
    jsonb_build_object(
      'vendor_name', v_name,
      'meal', target_meal,
      'diet', target_diet,
      'health_tags', existing_health,
      'decision', decision,
      'note', review_note
    )
  );
END
$function$;
