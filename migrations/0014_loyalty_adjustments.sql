-- Ajustes manuais do valor acumulado na fidelidade (saldo vindo do cartão de papel e correções).
-- Cada ajuste é um lançamento com sinal: nada é sobrescrito, o histórico fica auditável.
CREATE TABLE IF NOT EXISTS loyalty_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'Administrador',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_loyalty_adjustments_employee ON loyalty_adjustments(employee_id);
