import type { DailyRecord, Transaction } from '@/core/types';
import type { ColDef } from './types';

export function fmtExportDate(d: Date | string) {
  return new Date(d).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function fmtTxDate(d: Date | string | number) {
  return new Date(d).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** Daily Summary table dates (weekday + month + day), plus year since exports leave the page context. */
function fmtDailyRecordDate(d: Date | string) {
  return new Date(d).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Human labels that mirror the expense/cost tables shown in the UI. */
const EXPENSE_TYPE_LABELS: Record<string, string> = {
  expense_product: 'Purchases',
  expense_consumable: 'Consumables & Packaging',
  expense_fixed: 'Fixed expenses',
};

/** Payment-method labels mirroring the UI badges (Cash / Bank / bKash). */
const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  bank: 'Bank',
  bkash: 'bKash',
};

const NOTE_SEPARATOR = '\n[Note] ';

function titleCase(value: string) {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtTxType(type: string) {
  return EXPENSE_TYPE_LABELS[type] ?? titleCase(type);
}

function fmtTxMethod(method: string | null | undefined) {
  if (!method) return '-';
  return METHOD_LABELS[method] ?? titleCase(method);
}

function splitNote(value: string): { name: string; note: string } {
  const cut = value.indexOf(NOTE_SEPARATOR);
  if (cut < 0) return { name: value, note: '' };
  return { name: value.slice(0, cut), note: value.slice(cut + NOTE_SEPARATOR.length) };
}

function isBankFeeDescription(value: string): boolean {
  return /\b(?:card|bank|pos|merchant|payment processing)[\s-]+(?:(?:processing|transaction)[\s-]+)?(?:fees?|charges?)\b/i.test(
    value,
  );
}

function expenseDetails(t: Transaction): string {
  const category = t.category?.trim();
  return category ? `${t.description} | ${category}` : t.description;
}

function consumableItem(t: Transaction): string {
  const { name, note } = splitNote(t.description);
  return note ? `${name} | ${note}` : name;
}

function fixedCostDescription(t: Transaction): string {
  if (isBankFeeDescription(t.description)) return `Bank Fees | ${t.description}`;
  const { name, note } = splitNote(t.description);
  return note ? `${name} | ${note}` : name;
}

function qtyWithUnit(t: Transaction): string {
  if (t.quantity == null) return '-';
  return t.unit ? `${t.quantity} ${t.unit}` : String(t.quantity);
}

/** Standard transaction columns used as a generic fallback. */
export const TRANSACTION_COLUMNS: ColDef<Transaction>[] = [
  { header: 'Date', accessor: (t) => fmtTxDate(t.date), width: 14 },
  {
    header: 'Type',
    accessor: (t) => fmtTxType(t.type),
    width: 20,
  },
  { header: 'Description', accessor: 'description', width: 36 },
  { header: 'Amount (BDT)', accessor: (t) => t.amount, width: 16 },
  { header: 'Method', accessor: (t) => fmtTxMethod(t.method), width: 12 },
  { header: 'Channel', accessor: (t) => (t.channel ?? '-').replace(/_/g, ' '), width: 14 },
  { header: 'Category', accessor: (t) => t.category ?? '-', width: 18 },
  { header: 'Qty', accessor: (t) => t.quantity ?? '-', width: 8 },
  { header: 'Supplier', accessor: (t) => t.supplier ?? '-', width: 18 },
];

/** Alias — same columns, clearer name on finance pages. */
export const TRANSACTION_EXPORT_COLUMNS = TRANSACTION_COLUMNS;

/** Expense page table: Date, Type, Details, Supplier, Via, Cost. */
export const EXPENSE_EXPORT_COLUMNS: ColDef<Transaction>[] = [
  { header: 'Date', accessor: (t) => fmtTxDate(t.date), width: 14 },
  { header: 'Type', accessor: (t) => fmtTxType(t.type), width: 22 },
  { header: 'Details', accessor: expenseDetails, width: 36 },
  { header: 'Supplier', accessor: (t) => t.supplier ?? '-', width: 18 },
  { header: 'Via', accessor: (t) => fmtTxMethod(t.method), width: 12 },
  { header: 'Cost', accessor: (t) => t.amount, width: 14 },
];

/** Consumables table: Date, Group, Item, Qty, Unit cost, Supplier, Paid from, Amount. */
export const CONSUMABLE_EXPORT_COLUMNS: ColDef<Transaction>[] = [
  { header: 'Date', accessor: (t) => fmtTxDate(t.date), width: 14 },
  { header: 'Group', accessor: (t) => t.category || 'Other', width: 16 },
  { header: 'Item', accessor: consumableItem, width: 28 },
  { header: 'Qty', accessor: qtyWithUnit, width: 12 },
  { header: 'Unit cost', accessor: (t) => t.unitPrice ?? '-', width: 12 },
  { header: 'Supplier', accessor: (t) => t.supplier || '-', width: 18 },
  { header: 'Paid from', accessor: (t) => fmtTxMethod(t.method), width: 12 },
  { header: 'Amount', accessor: (t) => t.amount, width: 14 },
];

/** Fixed Expenses table: Date, Description, Via, Cost. */
export const FIXED_COST_EXPORT_COLUMNS: ColDef<Transaction>[] = [
  { header: 'Date', accessor: (t) => fmtTxDate(t.date), width: 14 },
  { header: 'Description', accessor: fixedCostDescription, width: 40 },
  { header: 'Via', accessor: (t) => fmtTxMethod(t.method), width: 12 },
  { header: 'Cost', accessor: (t) => t.amount, width: 14 },
];

/** Purchases table: Date, Item, Qty, Supplier, Via, Cost. */
export const PRODUCT_COST_EXPORT_COLUMNS: ColDef<Transaction>[] = [
  { header: 'Date', accessor: (t) => fmtTxDate(t.date), width: 14 },
  { header: 'Item', accessor: 'description', width: 28 },
  { header: 'Qty', accessor: qtyWithUnit, width: 12 },
  { header: 'Supplier', accessor: (t) => t.supplier ?? '-', width: 18 },
  { header: 'Via', accessor: (t) => fmtTxMethod(t.method), width: 12 },
  { header: 'Cost', accessor: (t) => t.amount, width: 14 },
];

/** Daily Summary table plus the expandable payment-method breakdown. */
export const DAILY_RECORD_EXPORT_COLUMNS: ColDef<DailyRecord>[] = [
  { header: 'Date', accessor: (r) => fmtDailyRecordDate(r.date), width: 16 },
  { header: 'Total Sales', accessor: 'totalSales', width: 14 },
  { header: 'Cash Received', accessor: 'cashSales', width: 14 },
  { header: 'bKash Received', accessor: 'bkashSales', width: 14 },
  { header: 'Bank Transfer', accessor: 'bankSales', width: 14 },
  { header: 'Foodpanda', accessor: 'foodpandaSales', width: 14 },
  { header: 'Foodi', accessor: 'foodiSales', width: 12 },
  { header: 'Total Expenses', accessor: 'dailyCosts', width: 14 },
  { header: 'Day Result', accessor: 'dailyAvail', width: 14 },
];
