-- AI agents (phase 1): enquiry import + follow-up agent, purchase RFQ / vendor quote / PO agent.
-- Every agent action is logged; agents draft and send only what the rules below allow, people approve the rest.

-- ---------- AI usage log ------------------------------------------------
create table ai_run (
  id uuid primary key default gen_random_uuid(),
  agent text not null,                 -- LEAD_REPLY, LEAD_MESSAGE, QUOTE_READ, QUOTE_ADVICE, SUPPLIER_SEARCH
  entity text, entity_id uuid,
  model text, input_tokens int not null default 0, output_tokens int not null default 0,
  ok boolean not null default true, error text,
  created_at timestamptz not null default now()
);
create index on ai_run(created_at);

-- ---------- Enquiry import ----------------------------------------------
create table lead_import (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  status text not null default 'PREVIEW' check (status in ('PREVIEW','IMPORTED','CANCELLED')),
  rows jsonb not null default '[]',    -- parsed rows with validation flags
  start_followup boolean not null default true,
  created_n int not null default 0, skipped_n int not null default 0,
  created_by uuid references employee(id), created_at timestamptz not null default now(), imported_at timestamptz
);

alter table contact add column opted_out boolean not null default false;
alter table contact add column opted_out_at timestamptz;

-- ---------- Follow-up agent ---------------------------------------------
create table lead_agent (
  lead_id uuid primary key references lead(id) on delete cascade,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','PAUSED','HANDED_OVER','OPTED_OUT','DONE')),
  attempts int not null default 0, max_attempts int not null default 4,
  next_at timestamptz, last_sent_at timestamptz, last_reply_at timestamptz,
  last_intent text, summary text, handover_reason text,
  extracted jsonb not null default '{}',   -- requirement, capacity, location, timeline, budget, future needs …
  started_by uuid references employee(id), started_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on lead_agent(status, next_at);

create table lead_message (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references lead(id) on delete cascade,
  direction text not null check (direction in ('OUT','IN')),
  channel text not null check (channel in ('EMAIL','WHATSAPP')),
  addr text, body text not null,
  status text not null default 'QUEUED' check (status in ('QUEUED','SENT','FAILED','RECEIVED')),
  provider text, provider_ref text, error text,
  intent text, by_ai boolean not null default false, attempt int,
  email_id uuid references email_message(id),
  created_at timestamptz not null default now()
);
create index on lead_message(lead_id, created_at);

-- ---------- Purchase agent ----------------------------------------------
alter table vendor add column categories text[] not null default '{}';   -- e.g. {PUMPS,BLOWERS,PIPES_VALVES,ELECTRICAL}
alter table vendor add column city text;
alter table vendor add column source text not null default 'MANUAL';      -- MANUAL | WEB_SEARCH
alter table vendor add column approved boolean not null default true;     -- new suppliers found online must be approved before contact
alter table vendor add column website text;

create table rfq (
  id uuid primary key default gen_random_uuid(),
  rfq_no text unique not null,
  wo_id uuid not null references work_order(id), pr_id uuid references purchase_requisition(id),
  title text not null, due_date date not null, notes text, delivery_place text,
  status text not null default 'OPEN' check (status in ('OPEN','CLOSED','AWARDED','CANCELLED')),
  recommendation jsonb,                -- last comparison: recommended quote, scores, reasons
  discovered jsonb,                    -- suppliers suggested from a web search (not contacted until approved)
  awarded_quote_id uuid, po_id uuid references purchase_order(id),
  created_by uuid references employee(id), created_at timestamptz not null default now()
);
create table rfq_line (
  id uuid primary key default gen_random_uuid(),
  rfq_id uuid not null references rfq(id) on delete cascade,
  sl int not null, pr_line_id uuid references pr_line(id),
  item_code text, description text not null, specification text,
  qty numeric(14,3) not null, uom text not null, budget_rate numeric(14,2) not null default 0
);
create table rfq_vendor (
  id uuid primary key default gen_random_uuid(),
  rfq_id uuid not null references rfq(id) on delete cascade,
  vendor_id uuid not null references vendor(id),
  token text unique not null,          -- private quote-form link
  status text not null default 'INVITED' check (status in ('INVITED','VIEWED','QUOTED','DECLINED')),
  email_status text, whatsapp_status text, error text,
  invited_at timestamptz not null default now(), viewed_at timestamptz, reminded_at timestamptz, decline_reason text,
  match_reason text,
  unique (rfq_id, vendor_id)
);
create table vendor_quote (
  id uuid primary key default gen_random_uuid(),
  rfq_id uuid not null references rfq(id) on delete cascade,
  vendor_id uuid not null references vendor(id),
  source text not null check (source in ('FORM','EMAIL','MANUAL')),
  status text not null default 'RECEIVED' check (status in ('RECEIVED','NEEDS_REVIEW','SUPERSEDED')),
  quote_ref text, quote_date date, validity_days int, delivery_days int,
  payment_terms text, credit_days int, advance_pct numeric(5,2),
  freight numeric(14,2) not null default 0, freight_basis text, packing numeric(14,2) not null default 0,
  warranty_months int, remarks text,
  subtotal numeric(16,2) not null default 0, gst_total numeric(16,2) not null default 0, landed_total numeric(16,2) not null default 0,
  attachment_ids uuid[] not null default '{}', email_id uuid references email_message(id),
  read_by_ai boolean not null default false, ai_notes text,
  submitted_by_name text, created_at timestamptz not null default now()
);
create index on vendor_quote(rfq_id, vendor_id);
create table vendor_quote_line (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references vendor_quote(id) on delete cascade,
  rfq_line_id uuid not null references rfq_line(id) on delete cascade,
  rate numeric(14,2), gst_pct numeric(5,2) not null default 18, make text, delivery_days int, remarks text,
  unique (quote_id, rfq_line_id)
);
alter table rfq add constraint rfq_award_fk foreign key (awarded_quote_id) references vendor_quote(id);

alter table purchase_order add column rfq_id uuid references rfq(id);
alter table purchase_order add column quote_id uuid references vendor_quote(id);

alter table email_message add column vendor_id uuid references vendor(id);
alter table email_message add column rfq_id uuid references rfq(id);
alter table email_message add column mailbox text not null default 'SALES';   -- SALES | PURCHASE
