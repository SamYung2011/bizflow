-- 141: employees 加 can_manage_products boolean
-- 模式照 can_ship / can_manage_item_map：admin 永遠通行 + 字段為 true 的非 admin 也通行。
-- 用途：「庫存 → 商品」標籤給特定非 admin 員工開「新增商品」和「編輯商品（含庫存、圖片）」；
--       刪除商品、Shopify 綁定對齊、供應商仍只給 admin。
-- Safe to rerun.

BEGIN;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS can_manage_products boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';

COMMIT;
