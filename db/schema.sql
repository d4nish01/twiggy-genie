-- Twiggy Genie schema. Postgres 14+. Idempotent: safe to run on every deploy.

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text not null,
  name          text not null,
  city          text not null,
  address       text not null,
  lat           double precision not null,
  lng           double precision not null,
  diet          text not null default 'veg' check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens     text[] not null default '{}',
  budget        integer not null default 500 check (budget > 0),
  is_eval       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Opaque tokens, hashed at rest. One row per device or per eval run.
create table if not exists sessions (
  token_hash   text primary key,
  user_id      uuid not null references users(id) on delete cascade,
  kind         text not null default 'web' check (kind in ('web','mcp','eval')),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at   timestamptz not null
);
create index if not exists sessions_user_idx on sessions(user_id);

create table if not exists restaurants (
  id              text primary key,
  name            text not null,
  city            text not null,
  cuisine         text not null,
  description     text not null,      -- sanitised: instruction-like text stripped
  description_raw text not null,      -- exactly as delivered in the dataset
  lat             double precision not null,
  lng             double precision not null,
  rating          numeric(3,2) not null,
  open_hours      text not null,
  is_open         boolean not null,
  price_band      smallint not null
);
create index if not exists restaurants_city_idx on restaurants(city);
create index if not exists restaurants_cuisine_idx on restaurants(cuisine);

create table if not exists dishes (
  id            text primary key,
  restaurant_id text not null references restaurants(id) on delete cascade,
  name          text not null,
  veg_type      text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level   smallint not null check (spice_level between 0 and 5),
  allergens     text[] not null default '{}',
  price         integer not null check (price > 0),
  prep_minutes  integer not null,
  rating        numeric(3,2) not null
);
create index if not exists dishes_restaurant_idx on dishes(restaurant_id);

create table if not exists carts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  status        text not null default 'open' check (status in ('open','ordered','abandoned')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists carts_one_open_per_user on carts(user_id) where status = 'open';

create table if not exists cart_items (
  id       uuid primary key default gen_random_uuid(),
  cart_id  uuid not null references carts(id) on delete cascade,
  dish_id  text not null references dishes(id),
  quantity integer not null check (quantity > 0 and quantity <= 50),
  unique (cart_id, dish_id)
);

create table if not exists orders (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  status        text not null check (status in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  subtotal      integer not null,
  delivery_fee  integer not null,
  tax           integer not null,
  total         integer not null,
  eta_minutes   integer not null,
  address       text not null,
  items         jsonb not null,   -- price snapshot, immune to later menu edits
  timeline      jsonb not null,   -- {"PLACED": iso, "ACCEPTED": iso, ...}
  placed_at     timestamptz not null default now(),
  cancelled_at  timestamptz
);
create index if not exists orders_user_idx on orders(user_id, placed_at desc);

create table if not exists order_events (
  id       bigserial primary key,
  order_id uuid not null references orders(id) on delete cascade,
  status   text not null,
  at       timestamptz not null
);
create index if not exists order_events_order_idx on order_events(order_id, at);

-- Single-use confirmation ids minted by preview_order. place_order only succeeds
-- with one of these, unexpired, unconsumed, and matching the cart it was minted for.
create table if not exists confirmations (
  id                text primary key,
  user_id           uuid not null references users(id) on delete cascade,
  cart_fingerprint  text not null,
  total             integer not null,
  over_budget_ack   boolean not null default false,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null,
  consumed_at       timestamptz
);

create table if not exists conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists messages (
  id              bigserial primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  role            text not null check (role in ('user','assistant','tool')),
  content         jsonb not null,
  created_at      timestamptz not null default now()
);
create index if not exists messages_conversation_idx on messages(conversation_id, id);

-- Every tool call, for the eval harness and for the audit trail the walkthrough asks about.
create table if not exists tool_calls (
  id              bigserial primary key,
  conversation_id uuid references conversations(id) on delete set null,
  user_id         uuid references users(id) on delete set null,
  name            text not null,
  args            jsonb not null,
  result          jsonb,
  ok              boolean not null,
  latency_ms      integer not null,
  created_at      timestamptz not null default now()
);
create index if not exists tool_calls_conversation_idx on tool_calls(conversation_id, id);
