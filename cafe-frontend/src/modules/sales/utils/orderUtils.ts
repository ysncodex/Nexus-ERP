/**
 * Order helpers — totals, draft building, ERP transaction mapping.
 */

import { generateId } from '@/shared/utils';
import { todayBusinessParts } from '@/shared/utils/businessDate';
import type { ReceiptStatus, Transaction } from '@/core/types';
import type { DiscountType, NewOrderData, OrderItem } from '../types/menuItem.types';

export const NO_TABLE = '— None —';

export function resolveOrderTimestamp(tx: Pick<Transaction, 'date' | 'createdAt'>): string {
  const dateMs = new Date(tx.date).getTime();
  if (!tx.createdAt) return new Date(dateMs).toISOString();

  const d = new Date(tx.date);
  const isLegacyNoon = d.getUTCHours() === 12 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  if (isLegacyNoon) return new Date(tx.createdAt).toISOString();
  return new Date(dateMs).toISOString();
}

export function getGiftQuantity(item: OrderItem): number {
  if (typeof item.giftQuantity === 'number') {
    return Math.min(Math.max(0, item.giftQuantity), item.quantity);
  }
  return item.isGift ? item.quantity : 0;
}

/**
 * Expands any partially-gifted OrderItem (e.g. quantity 2, giftQuantity 1)
 * into separate paid and gift OrderItem entries for receipts and DB persistence.
 */
export function expandOrderItems(items: OrderItem[]): OrderItem[] {
  return items.flatMap((oi) => {
    const giftQty = getGiftQuantity(oi);
    const paidQty = oi.quantity - giftQty;
    if (giftQty <= 0) {
      return [{ ...oi, isGift: false, giftQuantity: 0 }];
    }
    if (paidQty <= 0) {
      return [{ ...oi, quantity: giftQty, isGift: true, giftQuantity: giftQty }];
    }
    return [
      { ...oi, quantity: paidQty, isGift: false, giftQuantity: 0 },
      { ...oi, quantity: giftQty, isGift: true, giftQuantity: giftQty },
    ];
  });
}

export function lineUnitPrice(item: OrderItem): number {
  const giftQty = getGiftQuantity(item);
  if (giftQty >= item.quantity) return 0;
  const addonsTotal = item.addons?.reduce((sum, a) => sum + a.price, 0) || 0;
  return item.menuItem.price + addonsTotal;
}

export function lineTotal(item: OrderItem): number {
  const giftQty = getGiftQuantity(item);
  const paidQty = Math.max(0, item.quantity - giftQty);
  if (paidQty === 0) return 0;
  const addonsTotal = item.addons?.reduce((sum, a) => sum + a.price, 0) || 0;
  return (item.menuItem.price + addonsTotal) * paidQty;
}

export function computeGiftStats(items: OrderItem[]) {
  let giftItemCount = 0;
  let giftTotalValue = 0;
  for (const oi of items) {
    const giftQty = getGiftQuantity(oi);
    if (giftQty > 0) {
      giftItemCount += giftQty;
      giftTotalValue += oi.menuItem.price * giftQty;
    }
  }
  return { giftItemCount, giftTotalValue };
}

export function computeOrderTotals(
  items: OrderItem[],
  discountType: DiscountType,
  discountValue: number
) {
  const subtotal = items.reduce((s, oi) => s + lineTotal(oi), 0);
  let discount = 0;
  if (subtotal > 0 && discountValue > 0) {
    const raw =
      discountType === 'percent'
        ? Math.round((subtotal * Math.min(discountValue, 100)) / 100)
        : discountValue;
    discount = Math.min(raw, subtotal);
  }
  const total = subtotal - discount;
  const totalItems = items.reduce((s, oi) => s + oi.quantity, 0);
  const { giftItemCount, giftTotalValue } = computeGiftStats(items);
  return { subtotal, discount, total, totalItems, giftItemCount, giftTotalValue };
}

export function formatOrderNumber(): string {
  const { year, month, day } = todayBusinessParts();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `BB-${year}${pad(month)}${pad(day)}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export interface BuildDraftParams {
  items: OrderItem[];
  customerName: string;
  tableNumber: string;
  paymentMethod: 'cash' | 'bank' | 'bkash';
  channel: 'in_store' | 'takeaway' | 'delivery';
  /** Which platform a "Delivery" order belongs to (Foodpanda vs Foodi) —
   * required for delivery orders so Sales Channel reporting is accurate. */
  deliveryPlatform?: 'foodpanda' | 'foodi';
  discountType: DiscountType;
  discountValue: number;
  /**
   * When resuming/editing an existing pending order, reuse its id + order
   * number so saving updates the same record instead of creating a new one.
   */
  existingId?: string;
  existingOrderNumber?: string;
}

export function buildDraftOrder(params: BuildDraftParams): NewOrderData {
  const { subtotal, discount, total, giftItemCount, giftTotalValue } = computeOrderTotals(
    params.items,
    params.discountType,
    params.discountValue
  );
  const needsTable = params.channel === 'in_store' || params.channel === 'takeaway';
  const now = new Date().toISOString();

  return {
    id: params.existingId ?? generateId(),
    orderNumber: params.existingOrderNumber ?? formatOrderNumber(),
    items: params.items,
    customerName: params.customerName.trim(),
    tableNumber: needsTable ? params.tableNumber : NO_TABLE,
    paymentMethod: params.paymentMethod,
    channel: params.channel,
    deliveryPlatform: params.channel === 'delivery' ? params.deliveryPlatform ?? 'foodpanda' : undefined,
    subtotal,
    discount,
    discountType: params.discountValue > 0 ? params.discountType : undefined,
    discountValue: params.discountValue > 0 ? params.discountValue : undefined,
    tax: 0,
    total,
    customerPaid: 0,
    changeAmount: 0,
    createdAt: now,
    cashierName: '',
    giftItemCount,
    giftTotalValue,
  };
}

function mapPosChannelToErp(
  channel: NewOrderData['channel'],
  deliveryPlatform?: NewOrderData['deliveryPlatform']
) {
  if (channel === 'delivery') return deliveryPlatform ?? ('foodi' as const);
  return 'in_store' as const;
}

export function orderToTransaction(
  order: NewOrderData,
  status: ReceiptStatus
): Omit<Transaction, 'id' | 'date'> {
  const totalItems = order.items.reduce((s, oi) => s + oi.quantity, 0);
  const { giftItemCount, giftTotalValue } = computeGiftStats(order.items);
  const expandedItems = expandOrderItems(order.items);

  return {
    type: 'sale',
    amount: order.total,
    description:
      order.items.length === 1 && order.items[0].quantity === 1
        ? order.items[0].menuItem.name
        : `Order ${order.orderNumber} (${totalItems} items)`,
    ...(status === 'completed' ? { method: order.paymentMethod } : {}),
    channel: mapPosChannelToErp(order.channel, order.deliveryPlatform),
    customerName: order.customerName || undefined,
    category: order.items[0]?.menuItem.category,
    quantity: totalItems,
    discountAmount: order.discount > 0 ? order.discount : undefined,

    // Flatten addons here so database sees correct math and separate records
    receiptLines: expandedItems.flatMap((oi) => {
      const lines = [
        {
          name: oi.isGift ? `${oi.menuItem.name} (Gift)` : oi.menuItem.name,
          qty: oi.quantity,
          unitPrice: oi.isGift ? 0 : oi.menuItem.price,
          menuItemId: oi.menuItem.id,
          isGift: oi.isGift,
          giftReason: oi.giftReason,
          originalUnitPrice: oi.isGift ? oi.menuItem.price : undefined,
        },
      ];

      if (oi.addons && oi.addons.length > 0) {
        oi.addons.forEach((a) => {
          lines.push({
            name: `+ ${a.name}`,
            qty: oi.quantity,
            unitPrice: oi.isGift ? 0 : a.price,
            menuItemId: a.id,
            isGift: oi.isGift,
            giftReason: oi.giftReason, // Added to fix TS error
            originalUnitPrice: oi.isGift ? a.price : undefined,
          });
        });
      }

      return lines;
    }),
    receiptStatus: status,
    orderNumber: order.orderNumber,
    tableNumber: order.tableNumber !== NO_TABLE ? order.tableNumber : undefined,
    posChannel: order.channel,
    giftItemCount: giftItemCount > 0 ? giftItemCount : undefined,
    giftTotalValue: giftTotalValue > 0 ? giftTotalValue : undefined,
  };
}

export function orderToSalePayload(
  order: NewOrderData,
  status: ReceiptStatus
): import('@/core/api/services').SaleCreateData {
  const tx = orderToTransaction(order, status);
  const isPending = status === 'pending';
  const expandedItems = expandOrderItems(order.items);

  return {
    channel: tx.channel ?? 'in_store',
    ...(isPending ? {} : { paymentMethod: order.paymentMethod }),
    amount: tx.amount,
    description: tx.description,
    date: order.createdAt,
    orderNumber: tx.orderNumber,
    receiptStatus: tx.receiptStatus,
    posChannel: tx.posChannel,
    customerName: tx.customerName,
    tableNumber: tx.tableNumber,
    category: tx.category,
    quantity: tx.quantity,
    discountAmount: tx.discountAmount,
    giftItemCount: tx.giftItemCount,
    giftTotalValue: tx.giftTotalValue,
    cashier: tx.cashier,
    receiptLines: tx.receiptLines,
    subtotal: order.subtotal,
    customerPaid: isPending ? 0 : order.customerPaid,
    changeAmount: isPending ? 0 : order.changeAmount,
    discountType: order.discountType,
    discountValue: order.discountValue,
    tax: order.tax,

    // Flatten addons here as well to sync up DB perfectly
    orderItems: expandedItems.flatMap((oi) => {
      const items = [
        {
          menuItemId: oi.menuItem.id,
          name: oi.menuItem.name,
          unitPrice: oi.isGift ? 0 : oi.menuItem.price,
          quantity: oi.quantity,
          notes: oi.notes,
          isGift: oi.isGift,
          giftReason: oi.giftReason,
        },
      ];

      if (oi.addons && oi.addons.length > 0) {
        oi.addons.forEach((a) => {
          items.push({
            menuItemId: a.id,
            name: `+ ${a.name}`,
            unitPrice: oi.isGift ? 0 : a.price,
            quantity: oi.quantity,
            notes: undefined, // Added to fix TS error
            isGift: oi.isGift,
            giftReason: oi.giftReason, // Added to fix TS error
          });
        });
      }

      return items;
    }),
  };
}

export function transactionToSaleUpdate(
  tx: Transaction,
  payment?: { customerPaid?: number; changeAmount?: number }
): import('@/core/api/services').SaleUpdateData {
  return {
    channel: tx.channel,
    ...(tx.method ? { paymentMethod: tx.method } : {}),
    amount: tx.amount,
    description: tx.description,
    date: new Date(tx.date).toISOString(),
    orderNumber: tx.orderNumber,
    receiptStatus: tx.receiptStatus,
    posChannel: tx.posChannel,
    customerName: tx.customerName,
    tableNumber: tx.tableNumber,
    category: tx.category,
    quantity: tx.quantity,
    discountAmount: tx.discountAmount,
    giftItemCount: tx.giftItemCount,
    giftTotalValue: tx.giftTotalValue,
    cashier: tx.cashier,
    receiptLines: tx.receiptLines,
    customerPaid: payment?.customerPaid,
    changeAmount: payment?.changeAmount,
  };
}

/** Human-friendly label for a sale/order transaction — falls back to the receipt description. */
export function orderLabel(t: Pick<Transaction, 'orderNumber' | 'description'>): string {
  if (t.orderNumber) return t.orderNumber;
  const match = t.description.match(/BB-\d{8}-\d{4}/);
  return match ? match[0] : t.description.slice(0, 24) + (t.description.length > 24 ? '…' : '');
}

export function transactionToOrder(tx: Transaction): NewOrderData | null {
  if (!tx.receiptLines?.length || !tx.orderNumber) return null;

  const items: OrderItem[] = [];
  for (const line of tx.receiptLines) {
    const cleanName = line.name.replace(/ \(Gift\)$/, '');
    const id = line.menuItemId ?? `hist-${cleanName}`;
    const basePrice = line.originalUnitPrice ?? line.unitPrice;
    const giftQty = line.isGift ? line.qty : 0;
    const existing = items.find((o) => o.menuItem.id === id);

    if (existing) {
      const nextQty = existing.quantity + line.qty;
      const nextGiftQty = getGiftQuantity(existing) + giftQty;
      existing.quantity = nextQty;
      existing.giftQuantity = nextGiftQty;
      existing.isGift = nextGiftQty === nextQty;
      if (basePrice > 0 && existing.menuItem.price === 0) {
        existing.menuItem.price = basePrice;
      }
    } else {
      items.push({
        menuItem: {
          id,
          name: cleanName,
          category: 'Coffee',
          price: basePrice,
          available: true,
        },
        quantity: line.qty,
        isGift: Boolean(line.isGift),
        giftQuantity: giftQty,
        giftReason: line.giftReason,
        addons: [],
      });
    }
  }

  return {
    id: tx.id,
    orderNumber: tx.orderNumber,
    items,
    customerName: tx.customerName ?? '',
    tableNumber: tx.tableNumber ?? NO_TABLE,
    paymentMethod: tx.method ?? 'cash',
    channel: tx.posChannel ?? 'in_store',
    deliveryPlatform:
      tx.posChannel === 'delivery' ? (tx.channel === 'foodpanda' ? 'foodpanda' : 'foodi') : undefined,
    subtotal:
      tx.subtotal ??
      tx.receiptLines.reduce((s, l) => s + l.qty * l.unitPrice, 0) + (tx.discountAmount ?? 0),
    discount: tx.discountAmount ?? 0,
    discountType: tx.discountType,
    discountValue: tx.discountValue,
    tax: tx.tax ?? 0,
    total: tx.amount,
    customerPaid: tx.customerPaid ?? (tx.receiptStatus === 'pending' ? 0 : tx.amount),
    changeAmount: tx.changeAmount ?? 0,
    createdAt: resolveOrderTimestamp(tx),
    cashierName: tx.cashier ?? '',
    giftItemCount: tx.giftItemCount,
    giftTotalValue: tx.giftTotalValue,
  };
}
