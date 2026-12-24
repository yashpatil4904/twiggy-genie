CREATE TABLE IF NOT EXISTS restaurants (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  description text NOT NULL,          -- untrusted third-party text, never sent to the model
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  rating      real NOT NULL,
  open_hours  text NOT NULL,
  is_open     boolean NOT NULL,
  price_band  smallint NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id            text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  name          text NOT NULL,
  veg_type      text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level   smallint NOT NULL,
  allergens     text[] NOT NULL,
  price         integer NOT NULL CHECK (price > 0),
  prep_minutes  integer NOT NULL,
  rating        real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS users (
  id            text PRIMARY KEY,
  email         text UNIQUE NOT NULL,
  password_hash text,
  name          text NOT NULL,
  city          text NOT NULL,
  address       text NOT NULL,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  diet          text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens     text[] NOT NULL,
  budget        integer NOT NULL CHECK (budget > 0),
  is_eval       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Bearer tokens (web sessions and MCP). Only SHA-256 hashes are stored.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  expires_at timestamptz NOT NULL
);

-- One cart per user, one restaurant per cart.
CREATE TABLE IF NOT EXISTS carts (
  user_id       text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id),
  -- Extra limits stated for this order ("no peanuts"). They only ever tighten the profile.
  extra_allergens text[] NOT NULL DEFAULT '{}',
  extra_diet      text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id  text NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, dish_id)
);

-- A confirmation id is bound to one user and one exact cart snapshot. Single use.
CREATE TABLE IF NOT EXISTS confirmations (
  id_hash    text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash  text NOT NULL,
  total      integer NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

CREATE TABLE IF NOT EXISTS orders (
  id            text PRIMARY KEY,
  user_id       text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  status        text NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total         integer NOT NULL,
  eta_minutes   integer NOT NULL,
  address       text NOT NULL,
  placed_at     timestamptz NOT NULL DEFAULT now(),
  next_transition_at timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS orders_due ON orders(next_transition_at) WHERE next_transition_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  name     text NOT NULL,
  price    integer NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_events (
  id       bigserial PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status   text NOT NULL,
  at       timestamptz NOT NULL DEFAULT now()
);

-- Hosted Postgres such as Supabase serves tables over a public REST API. Row level security with
-- no policies shuts that door; this server connects as the table owner and is unaffected.
ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE dishes ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;

-- Shared group order. Friends join with the code and add dishes to the host's checkout.
CREATE TABLE IF NOT EXISTS groups (
  id            text PRIMARY KEY,
  code          text UNIQUE NOT NULL,
  host_user_id  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id),
  status        text NOT NULL CHECK (status IN ('OPEN','PLACED','CANCELLED')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS group_items (
  group_id text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (group_id, user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS group_confirmations (
  id_hash    text PRIMARY KEY,
  group_id   text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash  text NOT NULL,
  total      integer NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

ALTER TABLE groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_confirmations ENABLE ROW LEVEL SECURITY;
