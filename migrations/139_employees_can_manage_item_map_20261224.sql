-- 139: employees 加 can_manage_item_map boolean
-- 模式照 can_ship / can_view_revenue：admin 永遠通行 + 字段為 true 的非 admin 也通行。
-- 用途：「庫存 → Item 映射」標籤給特定非 admin 員工單獨開編輯權，不開放供應商 / 待扣減。
-- Safe to rerun.

BEGIN;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS can_manage_item_map boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';

COMMIT;
