-- Project journey: every stage of an order (PO acceptance, team, design, dispatch clearance, dispatch,
-- delivery, each I&C stage, handover, completion) is recorded once, sent to the client by email and
-- WhatsApp, and opens the next step's tasks for the team members involved.

-- People at the client who receive project updates (filled from the enquiry contact when the PO is accepted)
create table wo_client_contact (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references work_order(id) on delete cascade,
  name text not null, designation text, email text, mobile text,
  by_email boolean not null default true, by_whatsapp boolean not null default true,
  is_active boolean not null default true,
  created_by uuid references employee(id), created_at timestamptz not null default now(),
  check (coalesce(email,'') <> '' or coalesce(mobile,'') <> '')
);
create index on wo_client_contact(wo_id);
alter table work_order add column client_updates boolean not null default true;

-- One row per stage reached
create table wo_stage_event (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references work_order(id) on delete cascade,
  stage text not null,
  title text not null,           -- client-facing headline
  detail text,                   -- client-facing details
  ref_entity text, ref_id uuid,  -- design_submission, dispatch, ic_update ...
  attachment_ids uuid[] not null default '{}',
  notify_client boolean not null default true,
  created_by uuid references employee(id), created_at timestamptz not null default now()
);
create index on wo_stage_event(wo_id, created_at);

-- Every message to the client, per channel and recipient
create table client_message (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references work_order(id) on delete cascade,
  event_id uuid references wo_stage_event(id) on delete cascade,
  channel text not null check (channel in ('EMAIL','WHATSAPP')),
  contact_id uuid references wo_client_contact(id) on delete set null,
  to_addr text not null, to_name text,
  subject text, body text not null,
  status text not null default 'QUEUED' check (status in ('QUEUED','SENT','FAILED','SKIPPED')),
  provider text, provider_ref text, error text,
  attempts int not null default 0,
  created_at timestamptz not null default now(), sent_at timestamptz
);
create index on client_message(status) where status in ('QUEUED','FAILED');
create index on client_message(wo_id, created_at);

-- Drawings / design documents sent to the client for approval
create table design_submission (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references work_order(id) on delete cascade,
  rev_no int not null,
  title text not null, notes text,
  attachment_ids uuid[] not null default '{}',
  status text not null default 'SUBMITTED' check (status in ('SUBMITTED','APPROVED','APPROVED_WITH_COMMENTS','RESUBMIT')),
  client_remarks text, decided_at timestamptz, decision_recorded_by uuid references employee(id),
  submitted_by uuid references employee(id), submitted_at timestamptz not null default now(),
  unique (wo_id, rev_no)
);

-- Material is dispatched only after the dispatch clearance is approved
create table dispatch_clearance (
  id uuid primary key default gen_random_uuid(),
  wo_id uuid not null references work_order(id) on delete cascade,
  remarks text, inspection text,
  attachment_ids uuid[] not null default '{}',
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED')),
  decision_remarks text, client_ref text,
  requested_by uuid references employee(id), requested_at timestamptz not null default now(),
  decided_by uuid references employee(id), decided_at timestamptz
);
create index on dispatch_clearance(wo_id, status);

-- Tasks opened by a stage are closed automatically when the next stage is reached
alter table task add column auto_key text;
create index on task(entity_id, auto_key) where auto_key is not null;
