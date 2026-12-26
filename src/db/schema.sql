CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE NOT NULL,
  password_hash text,                       -- null for eval users, who can never log in
  name          text NOT NULL,
  kind          text NOT NULL DEFAULT 'member' CHECK (kind IN ('member', 'eval')),
  address       text NOT NULL,
  city          text NOT NULL,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  diet          text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens     text[] NOT NULL DEFAULT '{}',
  budget        integer CHECK (budget > 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only SHA-256 hashes are stored, so a database leak does not leak usable tokens.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('session', 'mcp')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
  description text NOT NULL,                -- UNTRUSTED: may contain prompt injections
  lat double precision NOT NULL, lng double precision NOT NULL,
  rating double precision NOT NULL, open_hours text NOT NULL,
  is_open boolean NOT NULL, price_band integer NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id),
  name text NOT NULL, veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL, spice_level integer NOT NULL, allergens text[] NOT NULL,
  price integer NOT NULL CHECK (price > 0), prep_minutes integer NOT NULL, rating double precision NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

-- One cart per user, one restaurant per cart.
CREATE TABLE IF NOT EXISTS carts (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text REFERENCES restaurants(id),
  avoid_allergens text[] NOT NULL DEFAULT '{}',  -- extra allergens for this order only
  max_total       integer                         -- "keep it under 300"
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  uuid NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id           text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash    text NOT NULL,
  stage        integer NOT NULL CHECK (stage IN (1, 2)),
  needs_second boolean NOT NULL,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

-- An order several people fill in through a shared link. The id is the secret in that link.
CREATE TABLE IF NOT EXISTS groups (
  id text PRIMARY KEY,
  host_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS groups_host ON groups (host_id);
CREATE TABLE IF NOT EXISTS group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  avoid_allergens text[] NOT NULL DEFAULT '{}',  -- the host's limits move here from their cart
  max_total integer,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_id);
CREATE TABLE IF NOT EXISTS group_items (
  member_id uuid NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (member_id, dish_id)
);
ALTER TABLE confirmations ADD COLUMN IF NOT EXISTS group_id text REFERENCES groups(id) ON DELETE CASCADE;

-- Status is not stored: it is derived from placed_at (see commerce/lifecycle.ts).
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  confirmation_id text UNIQUE NOT NULL REFERENCES confirmations(id),
  total integer NOT NULL, prep_minutes integer NOT NULL, travel_minutes integer NOT NULL,
  address text NOT NULL, placed_at timestamptz NOT NULL DEFAULT now(), cancelled_at timestamptz
);
-- Unique, so the database itself refuses to order one group twice.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS group_id text UNIQUE REFERENCES groups(id);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS order_items (
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id), name text NOT NULL,
  unit_price integer NOT NULL, quantity integer NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS chats (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  messages jsonb NOT NULL DEFAULT '[]'
);

-- Fixed-window rate limits, shared by all server instances.
CREATE TABLE IF NOT EXISTS rate_limits (
  key text NOT NULL, window_start timestamptz NOT NULL, hits integer NOT NULL,
  PRIMARY KEY (key, window_start)
);

-- One row per call to an AI model. The daily spending cap is a sum over this table.
CREATE TABLE IF NOT EXISTS ai_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  model text NOT NULL, ms integer NOT NULL,
  input_tokens integer NOT NULL, cached_tokens integer NOT NULL, output_tokens integer NOT NULL,
  cost_usd double precision NOT NULL, error text
);
CREATE INDEX IF NOT EXISTS ai_calls_at ON ai_calls (at);

-- How the AI read a sentence: search filters only. Results, prices and safety checks are never cached.
CREATE TABLE IF NOT EXISTS filter_cache (key text PRIMARY KEY, filters jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
