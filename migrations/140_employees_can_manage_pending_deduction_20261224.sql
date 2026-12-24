-- 140: employees 加 can_manage_pending_deduction boolean
-- 模式照 can_ship / can_view_revenue：admin 永遠通行 + 字段為 true 的非 admin 也通行。
-- 用途：「庫存 → 待扣減」標籤給特定非 admin 員工單獨開審核 / 忽略權，不開放供應商。
-- Safe to rerun.

BEGIN;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS can_manage_pending_deduction boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';

COMMIT;
