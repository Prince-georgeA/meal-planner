-- MealPlanner — Restock list update (Dec 2026)
-- Run once in: Supabase Dashboard → SQL Editor → New Query → paste → Run
-- Safe to run again. It only ADDS tables; nothing existing is changed or deleted.

-- Things you buy regularly (the "Running low?" buttons)
CREATE TABLE IF NOT EXISTS staples (
  key      TEXT PRIMARY KEY,                 -- matching key, e.g. 'tomato'
  name     TEXT NOT NULL,                    -- shown name, e.g. 'Tomato'
  section  TEXT NOT NULL DEFAULT 'Other',    -- group, e.g. 'Vegetables'
  position INTEGER NOT NULL DEFAULT 0
);

-- Items put on the shopping list directly (not via a meal's ingredients)
CREATE TABLE IF NOT EXISTS list_items (
  key      TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  added_at BIGINT NOT NULL                   -- unix ms
);

-- Per-item settings, shared by every recipe that uses the item
CREATE TABLE IF NOT EXISTS item_settings (
  key      TEXT PRIMARY KEY,
  store_id TEXT REFERENCES stores(id) ON DELETE SET NULL,  -- usual store
  basic    BOOLEAN NOT NULL DEFAULT FALSE,                 -- "always at home"
  note     TEXT                                            -- cleared once bought
);

-- Recently bought (for undo); entries older than a week are removed by the app
CREATE TABLE IF NOT EXISTS bought_log (
  id        TEXT PRIMARY KEY,
  key       TEXT NOT NULL,
  name      TEXT NOT NULL,
  bought_at BIGINT NOT NULL,
  refs      JSONB NOT NULL DEFAULT '[]',
  note      TEXT
);

-- App bookkeeping: data version, and a backup taken before the app converts old data
CREATE TABLE IF NOT EXISTS app_meta (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Same access rule as the existing tables: anyone using the app's key can read/write
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['staples', 'list_items', 'item_settings', 'bought_log', 'app_meta'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "anon_all" ON %I', t);
    EXECUTE format('CREATE POLICY "anon_all" ON %I FOR ALL TO anon USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO anon', t);
  END LOOP;
END $$;
