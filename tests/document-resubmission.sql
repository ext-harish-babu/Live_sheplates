-- Run on a disposable empty PostgreSQL database using psql -v ON_ERROR_STOP=1 -f tests/document-resubmission.sql.
create role anon;
create role authenticated;
create role service_role;
create schema storage;
create table storage.objects(bucket_id text,name text,metadata jsonb);
create table profiles(id uuid default gen_random_uuid(),role text);
create table notifications(recipient_id uuid,kind text,title text,body text,entity_type text,entity_id text);
create table vendors(id uuid,owner_id uuid,name text,onboarding_status text,verification_status text,updated_at timestamptz);
create table vendor_documents(id uuid default gen_random_uuid(),vendor_id uuid,document_type text,
  document_status text,verification_status text,reviewed_at timestamptz,created_at timestamptz default now(),
  access_revoked_at timestamptz,document_number text,expiry_date date,storage_path text,file_name text,
  file_size bigint,mime_type text,metadata jsonb);
-- Inlined from supabase/migrations/20261231000100_document_resubmission.sql for standard SQL compatibility.
alter table public.vendor_documents drop constraint if exists vendor_documents_document_status_check;
alter table public.vendor_documents add constraint vendor_documents_document_status_check
  check (document_status in ('uploaded','under_review','verified','rejected','superseded'));

create or replace function public.resubmit_vendor_document(
  p_vendor uuid, p_owner uuid, p_document uuid, p_path text, p_filename text,
  p_number text, p_expiry date, p_metadata jsonb, p_reviewed_at timestamptz
) returns uuid language plpgsql set search_path = public as $$
declare
  d public.vendor_documents%rowtype;
  v public.vendors%rowtype;
  replacement uuid;
  bytes bigint;
begin
  select * into strict v from public.vendors where id=p_vendor and owner_id=p_owner for update;
  select * into strict d from public.vendor_documents where id=p_document and vendor_id=p_vendor
    and document_status='rejected' and reviewed_at is not distinct from p_reviewed_at for update;
  if exists (select from public.vendor_documents where vendor_id=p_vendor
      and document_type=d.document_type and created_at>d.created_at)
    or exists (select from public.vendor_documents where storage_path=p_path)
    or split_part(p_path,'/',1) <> p_owner::text then
    raise exception 'Document changed. Refresh and upload a new PDF.';
  end if;
  select (metadata->>'size')::bigint into strict bytes from storage.objects
    where bucket_id='vendor-certificates' and name=p_path;

  update public.vendor_documents set document_status='superseded', access_revoked_at=now()
    where id=d.id;
  insert into public.vendor_documents(vendor_id,document_type,document_number,expiry_date,
    storage_path,file_name,file_size,mime_type,metadata,document_status,verification_status)
  values(p_vendor,d.document_type,p_number,p_expiry,p_path,p_filename,bytes,'application/pdf',
    p_metadata,'under_review','under_review') returning id into replacement;

  if d.document_type in ('food_certificate','fssai') then
    if to_jsonb(v) ? 'fssai_number' then
      execute 'update public.vendors set fssai_number=$1 where id=$2' using p_number,p_vendor;
    end if;
    if to_jsonb(v) ? 'expiry_date' then
      execute 'update public.vendors set expiry_date=$1 where id=$2' using p_expiry,p_vendor;
    end if;
  end if;
  if v.onboarding_status='correction_required' and not exists (
    select from public.vendor_documents where vendor_id=p_vendor and document_status='rejected'
  ) then
    update public.vendors set verification_status='under_review',
      onboarding_status='submitted_for_verification',updated_at=now() where id=p_vendor;
  end if;
  insert into public.notifications(recipient_id,kind,title,body,entity_type,entity_id)
    select id,'vendor_onboarding','Corrected document ready for review',
      format('%s resubmitted %s for review.',v.name,replace(d.document_type,'_',' ')),
      'vendor',p_vendor::text from public.profiles where role in ('admin','operations');
  return replacement;
end;
$$;
revoke all on function public.resubmit_vendor_document(uuid,uuid,uuid,text,text,text,date,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.resubmit_vendor_document(uuid,uuid,uuid,text,text,text,date,jsonb,timestamptz) to service_role;
do $$
declare
  vendor uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  moa uuid := gen_random_uuid();
  pan uuid := gen_random_uuid();
  replacement uuid;
begin
  insert into vendors values(vendor,owner_id,'Test kitchen','correction_required','changes_required');
  insert into profiles(role) values('operations'),('admin'),('vendor');
  insert into vendor_documents(id,vendor_id,document_type,document_status,created_at) values
    (moa,vendor,'entity_moa','rejected',now()-interval '1 day'),
    (pan,vendor,'pan','rejected',now()-interval '1 day'),
    (gen_random_uuid(),vendor,'food_certificate','verified',now()-interval '1 day');
  insert into storage.objects values
    ('vendor-certificates',owner_id||'/moa.pdf','{"size":123}'),
    ('vendor-certificates',owner_id||'/pan.pdf','{"size":456}');
  replacement := resubmit_vendor_document(vendor,owner_id,moa,owner_id||'/moa.pdf','moa.pdf',null,null,'{}',null);
  assert exists(select from vendor_documents where id=moa and document_status='superseded' and access_revoked_at is not null);
  assert exists(select from vendor_documents where id=replacement and document_status='under_review' and file_size=123 and access_revoked_at is null);
  assert exists(select from vendors where onboarding_status='correction_required');
  begin
    perform resubmit_vendor_document(vendor,owner_id,moa,owner_id||'/moa.pdf','moa.pdf',null,null,'{}',null);
    raise exception 'Duplicate replacement succeeded';
  exception when no_data_found then null;
  end;
  perform resubmit_vendor_document(vendor,owner_id,pan,owner_id||'/pan.pdf','pan.pdf','ABCDE1234F',null,'{}',null);
  assert exists(select from vendors where verification_status='under_review');
  assert exists(select from vendor_documents where document_type='food_certificate' and document_status='verified');
  assert (select count(*) from notifications)=4;
  assert not exists(select from notifications n join profiles p on p.id=n.recipient_id where role='vendor');
end;
$$;
