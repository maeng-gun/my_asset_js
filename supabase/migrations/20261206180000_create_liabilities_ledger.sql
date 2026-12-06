-- ==============================================================================
-- Migration: create_liabilities_ledger
-- Purpose:
--   Create public.liabilities and public.liability_transactions tables
--   following 4-Step Atomic Unit RLS, and extend alm_cashflow_schedules
--   with nullable liability_id FK.
-- ==============================================================================

-- 1. public.liabilities
CREATE TABLE IF NOT EXISTS public.liabilities (
  id BIGSERIAL PRIMARY KEY,
  -- [운용기록] 관리 영역
  title TEXT NOT NULL,
  lender TEXT,
  maturity_date DATE NULL,
  note TEXT,

  -- [ALM/유동성] 미래 추정 관리 영역
  annual_rate_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  rate_type TEXT NOT NULL DEFAULT 'fixed' CHECK (rate_type IN ('fixed', 'floating_deposit', 'floating_market')),
  interest_cadence TEXT NOT NULL DEFAULT 'annual' CHECK (interest_cadence IN ('annual', 'monthly')),
  repay_at_maturity BOOLEAN NOT NULL DEFAULT FALSE,
  non_pension_only BOOLEAN NOT NULL DEFAULT FALSE,
  interest_account TEXT NOT NULL DEFAULT '한투',

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.liabilities TO authenticated;
GRANT ALL ON public.liabilities TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.liabilities_id_seq TO authenticated, service_role;

ALTER TABLE public.liabilities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow service_role full access" ON public.liabilities;
CREATE POLICY "Allow service_role full access" ON public.liabilities
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access" ON public.liabilities;
CREATE POLICY "Allow authenticated full access" ON public.liabilities
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 2. public.liability_transactions
CREATE TABLE IF NOT EXISTS public.liability_transactions (
  id BIGSERIAL PRIMARY KEY,
  liability_id BIGINT NOT NULL REFERENCES public.liabilities(id) ON DELETE RESTRICT,
  tx_date DATE NOT NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('drawdown', 'repayment', 'interest')),
  amount_krw BIGINT NOT NULL CHECK (amount_krw > 0),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_liability_tx_liability_date
  ON public.liability_transactions (liability_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_liability_tx_date
  ON public.liability_transactions (tx_date);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.liability_transactions TO authenticated;
GRANT ALL ON public.liability_transactions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.liability_transactions_id_seq TO authenticated, service_role;

ALTER TABLE public.liability_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow service_role full access" ON public.liability_transactions;
CREATE POLICY "Allow service_role full access" ON public.liability_transactions
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access" ON public.liability_transactions;
CREATE POLICY "Allow authenticated full access" ON public.liability_transactions
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- 3. public.alm_cashflow_schedules 확장
ALTER TABLE public.alm_cashflow_schedules
  ADD COLUMN IF NOT EXISTS liability_id BIGINT NULL REFERENCES public.liabilities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_alm_cashflow_liability_id
  ON public.alm_cashflow_schedules (liability_id);
