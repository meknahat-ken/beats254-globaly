-- BEATS 254 GLOBAL: database schema (PostgreSQL)
--
-- The live site stores these records as JSON in Netlify Blobs, using the same field names in camelCase
-- and the keys producer:<id>, beat:<id>, order:<ref>, payment:<id>, code:<code>, dl:<hash>, ot:<hash>,
-- auction:<id>, bid:<auction>:<time>, invite:<token>, session:<hash> and login:<hash>.
-- This file is the table design for a future move to Postgres (for example Netlify DB). Keep the two in step.
--
-- Money is stored in whole Kenyan shillings (KES). 1 credit = KES 100, the platform's cut per sale.

create table producers (
  id                 text primary key,
  name               text not null,
  stage              text,
  email              text not null unique,
  phone              text not null,
  portfolio          text,
  founder            boolean not null default false,   -- invited founders: free for good, never charged
  lifetime           boolean not null default false,   -- activation fee approved (founders are always true)
  trial_ends_at     timestamptz,                       -- created_at + 30 days; null for founders
  credits            integer not null default 0,       -- 1 credit = KES 100; may go negative during the trial
  mpesa_kind         text check (mpesa_kind in ('till', 'paybill', 'number')),
  mpesa_number       text,
  mpesa_account      text,
  mpesa_name         text,
  paypal_me          text,                              -- https://paypal.me/<name>
  card_link          text,                              -- https card payment link
  status             text not null default 'active' check (status in ('active', 'suspended')),
  terms_version      text not null,
  terms_agreed_at    timestamptz not null,
  created_at         timestamptz not null default now(),
  check (mpesa_number is not null or paypal_me is not null or card_link is not null)
);

create table beats (
  id            text primary key,
  producer_id   text not null references producers (id),
  title         text not null,
  genre         text,
  bpm           integer,
  musical_key   text,
  mood          text,
  tags          text[] not null default '{}',
  cover_url     text,
  preview_url   text,
  download_url  text not null,          -- the untagged full file. Served only through download tokens.
  status        text not null default 'live' check (status in ('live', 'hidden')),
  auction_id    text,
  created_at    timestamptz not null default now()
);

create table licenses (
  id           text not null,
  beat_id      text not null references beats (id) on delete cascade,
  name         text not null,
  price_kes    integer not null check (price_kes >= 500),
  description  text,
  active       boolean not null default true,
  has_pdf      boolean not null default false,       -- a license is for sale only when this is true
  pdf_name     text,
  pdf_key      text,                                 -- where the PDF is stored (Blobs key today)
  primary key (beat_id, id)
);

create table payment_codes (
  code        text primary key,                      -- M-Pesa, PayPal or card codes, used once
  kind        text not null check (kind in ('order', 'platform')),
  ref         text not null,
  created_at  timestamptz not null default now()
);

create table orders (
  id              text primary key,                  -- order reference, for example ORD...
  kind            text not null check (kind in ('sale', 'auction')),
  status          text not null check (status in ('awaiting_payment', 'pending_confirmation', 'released', 'rejected', 'expired')),
  producer_id     text not null references producers (id),
  beat_id         text not null references beats (id),
  license_id      text,
  auction_id      text,
  amount_kes      integer not null check (amount_kes > 0),
  buyer_email     text not null,
  buyer_name      text not null,
  method          text check (method in ('mpesa', 'paypal', 'card')),
  payment_code    text unique references payment_codes (code),
  credit_charged  boolean not null default false,
  credit_trial    boolean not null default false,    -- true when the sale was made during the trial
  terms_version   text not null,
  agreed_at       timestamptz not null,
  submitted_at    timestamptz,
  confirmed_at    timestamptz,
  released_at     timestamptz,
  expires_at      timestamptz,                       -- auction offers: 12 hours to submit a code
  created_at      timestamptz not null default now()
);

create table platform_payments (
  id            text primary key,
  producer_id   text not null references producers (id),
  kind          text not null check (kind in ('activation', 'credits')),
  amount_kes    integer not null check (amount_kes > 0),
  credits       integer not null default 0 check (credits >= 0),
  mpesa_code    text not null unique references payment_codes (code),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at    timestamptz not null default now(),
  reviewed_at   timestamptz,
  check (kind <> 'activation' or amount_kes = 1300),
  check (kind <> 'credits' or (amount_kes % 100 = 0 and credits = amount_kes / 100))
);

create table credit_ledger (
  id           bigserial primary key,
  producer_id  text not null references producers (id),
  delta        integer not null,                     -- -1 per sale, +N per approved top-up
  reason       text not null check (reason in ('trial_sale', 'sale', 'topup', 'adjustment')),
  ref          text,                                 -- order or platform payment reference
  created_at   timestamptz not null default now()
);

create table download_tokens (
  token_hash     text primary key,                   -- sha256 of the token. The token itself is never stored.
  order_id       text not null references orders (id),
  expires_at     timestamptz not null,               -- 72 hours after the producer confirms
  max_downloads  integer not null default 5,
  downloads      integer not null default 0
);

create table order_page_tokens (
  token_hash  text primary key,                      -- live-bid winner's payment page link
  order_id    text not null references orders (id),
  expires_at  timestamptz not null
);

create table auctions (
  id           text primary key,
  beat_id      text not null references beats (id),
  producer_id  text not null references producers (id),
  status       text not null check (status in ('open', 'pending-payment', 'sold', 'ended')),
  start_bid    integer not null check (start_bid >= 500),
  increment    integer not null default 50 check (increment >= 10),
  ends_at      timestamptz not null,                 -- midnight Nairobi time at the end of the chosen date
  wav_url      text not null,
  winner_name  text,
  winner_email text,
  closed_at    timestamptz
);

create table bids (
  id            text primary key,
  auction_id    text not null references auctions (id),
  amount_kes    integer not null check (amount_kes > 0),
  bidder_name   text not null,
  bidder_email  text not null,
  terms_version text not null,
  agreed_at     timestamptz not null,
  created_at    timestamptz not null default now()
);

create table invites (
  token        text primary key,                     -- founder invite link
  label        text not null,
  stage        text,
  name         text,
  email        text,
  expires_at   timestamptz not null,
  used_at      timestamptz,
  producer_id  text references producers (id)
);

-- Eligibility, in one place. The Netlify function applies the same rules:
--   trial     : the trial is running. Sales and uploads are open. Each sale costs 1 credit, even in trial.
--   active    : activated, and holding at least 1 credit. Sales and uploads are open.
--   needs_credits : activated, but the balance is 0 or below. Uploads are open, sales are closed.
--   trial_expired : the trial ended without activation. Uploads and sales are closed.
--   founder   : free for good. Sales and uploads are open, and no credit is charged.
create view producer_state as
select
  p.id,
  case
    when p.founder then 'founder'
    when p.trial_ends_at is not null and now() < p.trial_ends_at then 'trial'
    when p.lifetime and p.credits > 0 then 'active'
    when p.lifetime then 'needs_credits'
    else 'trial_expired'
  end as state,
  (p.founder
    or (p.trial_ends_at is not null and now() < p.trial_ends_at)
    or (p.lifetime and p.credits > 0)) as can_sell,
  (p.founder or p.lifetime or (p.trial_ends_at is not null and now() < p.trial_ends_at)) as can_upload
from producers p;

create index beats_producer_idx on beats (producer_id);
create index orders_producer_status_idx on orders (producer_id, status);
create index platform_payments_status_idx on platform_payments (status);
create index credit_ledger_producer_idx on credit_ledger (producer_id, created_at);
create index auctions_status_idx on auctions (status, ends_at);
create index bids_auction_idx on bids (auction_id, amount_kes desc, created_at);
