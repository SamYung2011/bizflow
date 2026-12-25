-- 141: employees 加 can_manage_products boolean
-- 模式照 can_ship / can_manage_item_map：admin 永遠通行 + 字段為 true 的非 admin 也通行。
-- 用途：「庫存 → 商品」標籤給特定非 admin 員工開「新增商品」和「編輯商品（含庫存、圖片）」；
--       刪除商品、Shopify 綁定對齊、供應商仍只給 admin。
-- 沒綁 Shopify 的商品由網頁直接寫 products，原規則只放 is_bf_admin()，
-- 所以另加三條：開了開關的人能新增、修改商品行，能刪子型號（編輯時去掉子型號要用）；整個商品刪除仍只給 admin。
-- Safe to rerun.

BEGIN;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS can_manage_products boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.can_manage_products()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS(
    SELECT 1 FROM public.employees
    WHERE user_id = auth.uid()
      AND active = true
      AND can_manage_products = true
  );
$function$;

DROP POLICY IF EXISTS products_manage_products_insert ON public.products;
CREATE POLICY products_manage_products_insert ON public.products
  FOR INSERT TO authenticated
  WITH CHECK (has_bizflow_main_access() AND can_manage_products());

DROP POLICY IF EXISTS products_manage_products_update ON public.products;
CREATE POLICY products_manage_products_update ON public.products
  FOR UPDATE TO authenticated
  USING (has_bizflow_main_access() AND can_manage_products())
  WITH CHECK (has_bizflow_main_access() AND can_manage_products());

DROP POLICY IF EXISTS products_manage_products_delete_variant ON public.products;
CREATE POLICY products_manage_products_delete_variant ON public.products
  FOR DELETE TO authenticated
  USING (has_bizflow_main_access() AND can_manage_products() AND parent_product_id IS NOT NULL);

NOTIFY pgrst, 'reload schema';

COMMIT;
