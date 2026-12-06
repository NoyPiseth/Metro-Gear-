BEGIN;

CREATE TABLE IF NOT EXISTS report_other_entries (
  id SERIAL PRIMARY KEY,
  brand TEXT NOT NULL CHECK (brand IN ('Metro Gear', 'Vera Case')),
  description TEXT NOT NULL,
  amount NUMERIC(10, 2) NOT NULL,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE
);

INSERT INTO report_other_entries (id, brand, description, amount, entry_date)
SELECT id, 'Metro Gear', title, -amount, expense_date
FROM expenses
ON CONFLICT (id) DO NOTHING;

SELECT setval(
  pg_get_serial_sequence('report_other_entries', 'id')::regclass,
  COALESCE(MAX(id), 1),
  COUNT(*) > 0
)
FROM report_other_entries;

COMMIT;
