import { addMonthsClamped, invoiceWarrantyMonths, isNonWarrantyItem } from '../../supabase/functions/_shared/invoice-document/warranty.js'

export { isNonWarrantyItem }

// 優先沿用發票快照，再按開票日套用基本保修期。
export function itemWarrantyMonths(item, prod, invoiceDate) {
  if (isNonWarrantyItem(item?.name)) return 0
  return invoiceWarrantyMonths(invoiceDate, item.warranty_months ?? prod?.warranty_months)
}

export function itemWarrantyEnd(item, prod, invoiceDate) {
  return addMonthsClamped(invoiceDate, itemWarrantyMonths(item, prod, invoiceDate))
}
