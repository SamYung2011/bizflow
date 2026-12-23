import { buildInvoiceDocument, invoiceNumber } from "../../../supabase/functions/_shared/invoice-document/invoice-document.js";
export { buildInvoiceDocument, toPrintableOrder } from "../../../supabase/functions/_shared/invoice-document/invoice-document.js";

export function printInvoice(order, mode = { invoice: true, receipt: true }) {
  const html = buildInvoiceDocument(order, mode);
  if (!html) return true;

  const printWindow = window.open("", "_blank");
  if (!printWindow) return false;

  printWindow.document.write(html);
  printWindow.document.close();
  try {
    printWindow.document.title = `DC${invoiceNumber(order)}`;
  } catch {}
  setTimeout(() => printWindow.print(), 500);
  return true;
}
