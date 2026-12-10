CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku varchar(80) NOT NULL UNIQUE,
  name varchar(160) NOT NULL,
  unit varchar(16) NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  active boolean NOT NULL DEFAULT true,
  display_duration_minutes integer NOT NULL DEFAULT 240 CHECK (display_duration_minutes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS product_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  UNIQUE(product_id, version),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_recipe_per_product ON product_recipes(product_id) WHERE valid_to IS NULL;
CREATE TABLE IF NOT EXISTS recipe_items (
  recipe_id uuid NOT NULL REFERENCES product_recipes(id) ON DELETE RESTRICT,
  ingredient_product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit varchar(16) NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  PRIMARY KEY(recipe_id, ingredient_product_id)
);
CREATE TABLE IF NOT EXISTS inventory_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  lot_code varchar(80) NOT NULL,
  quantity_received numeric(14,3) NOT NULL CHECK (quantity_received > 0),
  quantity_on_hand numeric(14,3) NOT NULL CHECK (quantity_on_hand >= 0 AND quantity_on_hand <= quantity_received),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  received_at timestamptz NOT NULL DEFAULT now(),
  best_before timestamptz NOT NULL,
  state varchar(16) NOT NULL CHECK (state IN ('FROZEN','THAWING','DISPLAY','CONSUMED','EXPIRED','WRITTEN_OFF')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  UNIQUE(product_id, lot_code)
);
CREATE INDEX IF NOT EXISTS inventory_lots_fefo ON inventory_lots(product_id,best_before,received_at,id) WHERE quantity_on_hand > 0;
CREATE INDEX IF NOT EXISTS inventory_lots_expiration ON inventory_lots(expires_at,id) WHERE state='DISPLAY';
CREATE TABLE IF NOT EXISTS sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_subject varchar(255) NOT NULL,
  idempotency_key varchar(128) NOT NULL,
  request_hash char(64) NOT NULL,
  response jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_subject,idempotency_key)
);
CREATE TABLE IF NOT EXISTS sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  recipe_version integer NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  total_cost numeric(14,4) NOT NULL CHECK (total_cost >= 0)
);
CREATE TABLE IF NOT EXISTS writeoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id uuid NOT NULL REFERENCES inventory_lots(id) ON DELETE RESTRICT,
  reason varchar(16) NOT NULL CHECK (reason IN ('EXPIRED','DAMAGED','MANUAL')),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id uuid NOT NULL REFERENCES inventory_lots(id) ON DELETE RESTRICT,
  sale_item_id uuid REFERENCES sale_items(id) ON DELETE RESTRICT,
  writeoff_id uuid REFERENCES writeoffs(id) ON DELETE RESTRICT,
  quantity_delta numeric(14,3) NOT NULL CHECK (quantity_delta <> 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (sale_item_id IS NOT NULL AND writeoff_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS lifecycle_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id uuid NOT NULL REFERENCES inventory_lots(id) ON DELETE RESTRICT,
  actor_subject varchar(255) NOT NULL,
  from_state varchar(16) NOT NULL,
  to_state varchar(16) NOT NULL,
  reason varchar(240) NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_subject varchar(255) NOT NULL,
  action varchar(80) NOT NULL,
  entity_type varchar(80) NOT NULL,
  entity_id uuid NOT NULL,
  correlation_id varchar(128) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
