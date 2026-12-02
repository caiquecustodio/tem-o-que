-- Fidelidade por valor (R$) e registro da entrega da recompensa.
-- A tabela é recriada para aceitar o novo modo sem a restrição antiga de CHECK.
CREATE TABLE loyalty_settings_v2 (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'product',
  card_title TEXT NOT NULL DEFAULT 'Cartão fidelidade',
  card_message TEXT NOT NULL DEFAULT 'Junte pontos e ganhe recompensas!',
  card_color TEXT NOT NULL DEFAULT '#047857',
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  product_quantity INTEGER NOT NULL DEFAULT 5 CHECK (product_quantity > 0),
  reward_quantity INTEGER NOT NULL DEFAULT 1 CHECK (reward_quantity > 0),
  purchase_threshold INTEGER NOT NULL DEFAULT 5 CHECK (purchase_threshold > 0),
  reward_credits INTEGER NOT NULL DEFAULT 5 CHECK (reward_credits > 0),
  threshold_cents INTEGER NOT NULL DEFAULT 7000,
  reward_label TEXT NOT NULL DEFAULT '1 lanche',
  starts_at TEXT,
  updated_at TEXT NOT NULL
);

INSERT INTO loyalty_settings_v2 (
  id, enabled, mode, card_title, card_message, card_color, product_id,
  product_quantity, reward_quantity, purchase_threshold, reward_credits, starts_at, updated_at
)
SELECT id, enabled, mode, card_title, card_message, card_color, product_id,
       product_quantity, reward_quantity, purchase_threshold, reward_credits, starts_at, updated_at
FROM loyalty_settings;

DROP TABLE loyalty_settings;
ALTER TABLE loyalty_settings_v2 RENAME TO loyalty_settings;

CREATE TABLE IF NOT EXISTS loyalty_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  redeemed_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'Administrador',
  note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_employee ON loyalty_redemptions(employee_id);
