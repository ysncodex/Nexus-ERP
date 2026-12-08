import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, memo } from 'react';
import {
  Search,
  X,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  Printer,
  CheckCircle2,
  Coffee,
  Banknote,
  Smartphone,
  Landmark,
  UtensilsCrossed,
  User,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  CornerDownRight,
  ReceiptText,
  Store,
  Package2,
  Bike,
  AlertCircle,
  Tag,
  Gift,
  Loader2,
  Send,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { menuService, salesService } from '@/core/api/services';
import { useCanMutate } from '@/shared/hooks';
import { useERP } from '@/core/context/useERP';
import { notifyReadOnlyBlocked } from '@/shared/utils';
import type { Transaction, PaymentMethod } from '@/core/types';
import { clearLegacyPosStorage } from '../utils/posStorageMigration';
import {
  ALL_CATEGORIES,
  CATEGORY_STYLES,
  TABLE_OPTIONS,
  type MenuItem,
  type MenuCategory,
  type OrderItem,
  type NewOrderData,
  type DiscountType,
} from '../types/menuItem.types';
import { RECEIPT_CSS, buildCustomerReceiptHTML, buildKitchenChitHTML } from '../utils/receiptPrint';
import { printOrderAsync } from '../utils/posPrintService';
import {
  NO_TABLE,
  getGiftQuantity,
  expandOrderItems,
  computeOrderTotals,
  buildDraftOrder,
  orderToSalePayload,
  transactionToOrder,
  transactionToSaleUpdate,
  orderLabel,
} from '../utils/orderUtils';
import { PaymentPanel } from '../components/PaymentPanel';
import { PendingOrdersDrawer } from '../components/PendingOrdersDrawer';
import { PendingPaymentModal } from '../components/PendingPaymentModal';
import { ManagerPasswordModal } from '@/shared/components/ui';
import { getOfflineQueueCount, isPosOnline, persistPosOrder } from '../utils/posOfflineQueue';

// ─── Constants ────────────────────────────────────────────────────────────────

const CHANNEL_LABELS: Record<string, string> = {
  in_store: 'Dine In',
  takeaway: 'Takeaway',
  delivery: 'Delivery',
};

const DELIVERY_PLATFORM_LABELS: Record<string, string> = {
  foodpanda: 'Foodpanda',
  foodi: 'Foodi',
};

/** "Delivery" alone doesn't say which platform — append it when known. */
function channelDisplayLabel(order: Pick<NewOrderData, 'channel' | 'deliveryPlatform'>): string {
  const base = CHANNEL_LABELS[order.channel] ?? order.channel;
  if (order.channel === 'delivery' && order.deliveryPlatform) {
    return `${base} · ${DELIVERY_PLATFORM_LABELS[order.deliveryPlatform]}`;
  }
  return base;
}

const ITEMS_PER_PAGE = 12;

// ─── Category Dot ─────────────────────────────────────────────────────────────

function CategoryDot({ category }: { category: MenuCategory }) {
  const s = CATEGORY_STYLES[category];
  return (
    <span className="flex items-center gap-1">
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${s.dot}`} />
      <span className={`text-[9px] font-bold uppercase tracking-wide ${s.text}`}>{category}</span>
    </span>
  );
}

// ─── Product Card (horizontal) ────────────────────────────────────────────────

const OrderProductCard = memo(function OrderProductCard({
  item,
  qty,
  onAdd,
}: {
  item: MenuItem;
  qty: number;
  onAdd: (i: MenuItem) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onAdd(item)}
      aria-label={`Add ${item.name}, ৳${item.price}${qty > 0 ? `, ${qty} in cart` : ''}`}
      title={item.name}
      className={`w-full min-h-[88px] flex items-center gap-3 text-left bg-white rounded-xl border p-3.5 transition-all duration-150 motion-reduce:transition-none active:scale-[0.985] motion-reduce:active:scale-100 select-none group relative shadow-sm
        ${
          qty > 0
            ? 'border-amber-400 ring-2 ring-amber-100 shadow-sm'
            : 'border-slate-200 hover:border-amber-300 hover:shadow-sm'
        }`}
    >
      {qty > 0 && (
        <span className="absolute -top-2 -left-2 min-w-5 h-5 px-1 bg-amber-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center z-10 shadow">
          {qty}
        </span>
      )}

      <div className="flex-1 min-w-0">
        <CategoryDot category={item.category} />
        <p className="line-clamp-2 whitespace-normal break-words text-sm font-bold text-slate-800 mt-1 leading-snug">
          {item.name}
        </p>
      </div>

      <div className="flex flex-col items-center gap-1.5 shrink-0">
        <span className="text-sm font-bold text-slate-800 tabular-nums">৳{item.price}</span>
        <span
          className={`w-[30px] h-[30px] rounded-full border flex items-center justify-center transition-all
          ${
            qty > 0
              ? 'bg-amber-500 border-amber-500 text-white'
              : 'border-slate-200 text-slate-400 group-hover:border-amber-400 group-hover:text-amber-500'
          }`}
        >
          <Plus size={14} />
        </span>
      </div>
    </button>
  );
});

// ─── Cart Item Row ────────────────────────────────────────────────────────────

const CartItemRow = memo(function CartItemRow({
  orderItem,
  onIncrement,
  onDecrement,
  onRemove,
  onToggleGift,
  onChangeGiftQty,
  onAddAddon,
  onRemoveAddon,
}: {
  orderItem: OrderItem;
  onIncrement: () => void;
  onDecrement: () => void;
  onRemove: () => void;
  onToggleGift: () => void;
  onChangeGiftQty: (nextGiftQty: number) => void;
  onAddAddon: () => void;
  onRemoveAddon: (idx: number) => void;
}) {
  const { menuItem: item, quantity, addons } = orderItem;
  const giftQty = getGiftQuantity(orderItem);
  const paidQty = Math.max(0, quantity - giftQty);
  const hasGift = giftQty > 0;
  const isAllGift = giftQty === quantity && quantity > 0;

  // Isolate the base calculation for clear display
  const fullTotal = item.price * quantity;
  const baseTotal = item.price * paidQty;

  return (
    <div
      className={`flex flex-col gap-1 py-2 [@media(max-width:480px)]:[&_button]:min-w-6 [@media(max-width:480px)]:[&_button]:w-6 [@media(max-width:480px)]:[&_button]:h-6 [@media(max-width:480px)]:[&_button]:p-1 [&_button]:opacity-100 [&_button]:min-w-7 [&_button]:w-7 [&_button]:h-7 [&_button]:p-1.5 border-b border-slate-100 last:border-0 group ${isAllGift && quantity === 1 ? 'bg-emerald-50/50 -mx-1 px-1 rounded-lg' : ''}`}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 [@media(max-width:480px)]:gap-1">
        <div className="flex items-center gap-1.5 [@media(max-width:480px)]:gap-1 shrink-0">
          <button
            type="button"
            onClick={onAddAddon}
            title="Add Extra"
            aria-label={`Add extra to ${item.name}`}
            className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-500 transition-all"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            onClick={onToggleGift}
            title={hasGift ? 'Remove gift' : 'Mark as gift'}
            aria-label={`${hasGift ? 'Remove gift from' : 'Mark as gift:'} ${item.name}`}
            aria-pressed={hasGift}
            className={`p-1.5 rounded-lg border transition-all ${
              hasGift
                ? 'border-emerald-400 bg-emerald-100 text-emerald-600'
                : 'border-slate-200 text-slate-500 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-500'
            }`}
          >
            <Gift size={12} />
          </button>
        </div>

        <div className="min-w-0 pl-1 [@media(max-width:480px)]:pl-0">
          <div className="flex items-center gap-1.5">
            <p
              title={item.name}
              className="min-w-0 truncate [@media(max-width:480px)]:whitespace-normal [@media(max-width:480px)]:line-clamp-2 [@media(max-width:480px)]:break-words text-[13px] font-semibold text-slate-800 leading-snug"
            >
              {item.name}
            </p>
            {quantity === 1 && isAllGift && (
              <span className="text-[9px] font-bold uppercase tracking-wide text-emerald-600 bg-emerald-100 px-1.5 py-0.5 rounded shrink-0">
                Gift
              </span>
            )}
          </div>
          <p className="truncate text-[10px] text-slate-500">
            {quantity === 1 && isAllGift
              ? `Was ৳${item.price} · now free`
              : quantity >= 2 && hasGift
                ? `৳${item.price} base · ${paidQty} paid, ${giftQty} gift`
                : `৳${item.price} base`}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label={`Decrease quantity of ${item.name}`}
            onClick={onDecrement}
            className="w-6 h-6 rounded-full border border-slate-200 flex items-center justify-center text-slate-500 hover:border-red-300 hover:text-red-500 hover:bg-red-50 transition-all"
          >
            <Minus size={11} />
          </button>
          <span className="text-xs font-bold text-slate-800 min-w-4 text-center tabular-nums">
            {quantity}
          </span>
          <button
            type="button"
            aria-label={`Increase quantity of ${item.name}`}
            onClick={onIncrement}
            className="w-6 h-6 rounded-full border border-slate-200 flex items-center justify-center text-slate-500 hover:border-amber-400 hover:text-amber-500 hover:bg-amber-50 transition-all"
          >
            <Plus size={11} />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {quantity >= 2 && hasGift ? (
            <span className="inline-flex items-center justify-end gap-1 text-xs font-bold whitespace-nowrap tabular-nums">
              <span className="text-[10px] font-medium text-slate-400 line-through">
                ৳{fullTotal}
              </span>
              <ArrowRight size={10} className="text-emerald-600 shrink-0" />
              <span className={isAllGift ? 'text-emerald-600' : 'text-slate-800'}>
                {isAllGift ? 'FREE' : `৳${baseTotal}`}
              </span>
            </span>
          ) : (
            <span className="text-xs font-bold text-slate-800 min-w-10 [@media(max-width:480px)]:min-w-8 whitespace-nowrap text-right tabular-nums">
              {isAllGift ? 'FREE' : `৳${baseTotal}`}
            </span>
          )}
          <button
            type="button"
            aria-label={`Remove ${item.name}`}
            onClick={onRemove}
            className="p-1 rounded hover:bg-red-50 text-slate-500 hover:text-red-400 transition-all"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* Connected Gift Sub-row when 2 or more of the same item are selected */}
      {quantity >= 2 && hasGift && (
        <div className="flex items-center justify-between gap-2 mt-0.5 ml-1 pl-2 py-1 pr-1 rounded-md bg-emerald-50/70 border-l-2 border-emerald-400 text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0 text-emerald-800">
            <CornerDownRight size={11} className="text-emerald-600 shrink-0" />
            <span className="text-[9px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded shrink-0">
              Gift
            </span>
            <span className="truncate text-[10px] text-emerald-700 font-medium">
              {giftQty} of {quantity} free (Was ৳{item.price * giftQty} · FREE)
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0 [&_button]:!min-w-5 [&_button]:!w-5 [&_button]:!h-5 [&_button]:!p-0">
            <button
              type="button"
              aria-label={`Decrease gift quantity of ${item.name}`}
              onClick={() => onChangeGiftQty(giftQty - 1)}
              className="rounded-full border border-emerald-300 bg-white flex items-center justify-center text-emerald-700 hover:bg-emerald-100 transition-all"
            >
              <Minus size={9} />
            </button>
            <span className="text-[11px] font-bold text-emerald-800 min-w-3.5 text-center tabular-nums">
              {giftQty}
            </span>
            <button
              type="button"
              disabled={giftQty >= quantity}
              aria-label={`Increase gift quantity of ${item.name}`}
              onClick={() => onChangeGiftQty(giftQty + 1)}
              className="rounded-full border border-emerald-300 bg-white flex items-center justify-center text-emerald-700 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
            >
              <Plus size={9} />
            </button>
            <button
              type="button"
              aria-label={`Remove gift from ${item.name}`}
              onClick={() => onChangeGiftQty(0)}
              className="text-emerald-600 hover:text-red-500 ml-0.5 rounded"
            >
              <X size={10} />
            </button>
          </div>
        </div>
      )}

      {/* Render Addons visually broken out with correct multiplying math */}
      {addons && addons.length > 0 && (
        <div className="flex flex-col gap-0.5 mt-1 ml-1 pl-2 border-l-2 border-amber-200">
          {addons.map((addon, idx) => (
            <div key={idx} className="flex items-center justify-between text-[11px] text-slate-500">
              <span className="flex items-center gap-1">
                <Tag size={10} className="text-amber-400" /> {addon.name}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-semibold">+ ৳{paidQty === 0 ? 0 : addon.price * paidQty}</span>
                <button
                  type="button"
                  aria-label={`Remove ${addon.name} from ${item.name}`}
                  onClick={() => onRemoveAddon(idx)}
                  className="text-slate-500 hover:text-red-400 p-0.5 rounded"
                >
                  <X size={10} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

// ─── Receipt / Chit preview ───────────────────────────────────────────────────

function ReceiptPreview({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

// ─── Add-on Selection Modal ───────────────────────────────────────────────────

function AddonSelectionModal({
  isOpen,
  catalog,
  onClose,
  onSelect,
}: {
  isOpen: boolean;
  catalog: MenuItem[];
  onClose: () => void;
  onSelect: (item: MenuItem) => void;
}) {
  const [search, setSearch] = useState('');

  if (!isOpen) return null;

  // FIX: Filter strictly by 'Add On' category first, then by the search term.
  const filtered = catalog.filter(
    (c) => c.category === 'Add On' && c.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-slate-50 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[80vh]">
        <div className="bg-white p-4 border-b flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-800">Select Add-on / Extra</h3>
          <button onClick={onClose} className="p-1 hover:bg-slate-100 rounded-lg">
            <X size={18} />
          </button>
        </div>
        <div className="p-4 bg-white border-b shrink-0">
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search extras..."
              className="w-full pl-9 pr-4 py-2.5 rounded-xl border outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 text-sm transition-all"
            />
          </div>
        </div>
        <div className="p-4 flex-1 overflow-y-auto custom-scrollbar">
          {filtered.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {filtered.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    onSelect(item);
                    setSearch(''); // Clear search on selection for next time
                  }}
                  className="flex items-center justify-between p-3 rounded-xl border bg-white hover:border-amber-400 hover:shadow-sm transition-all text-left"
                >
                  <div className="min-w-0 pr-2">
                    <p className="text-xs font-bold text-slate-800 truncate">{item.name}</p>
                  </div>
                  <span className="text-xs font-bold text-amber-600 whitespace-nowrap shrink-0">
                    + ৳{item.price}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-32 text-slate-400">
              <p className="text-sm font-semibold text-slate-500">No Add-ons found</p>
              <p className="text-xs text-slate-400 mt-1">Check your menu categories</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Order Completion Modal ───────────────────────────────────────────────────

function OrderCompletionModal({
  order,
  onClose,
  onPrintAndComplete,
  onSubmitPending,
}: {
  order: NewOrderData;
  onClose: () => void;
  onPrintAndComplete: (order: NewOrderData, kind: 'customer' | 'both') => Promise<void>;
  onSubmitPending: (order: NewOrderData) => void;
}) {
  const [activeTab, setActiveTab] = useState<'payment' | 'customer' | 'kitchen'>('payment');
  const [customerPaidStr, setCustomerPaidStr] = useState(
    order.paymentMethod === 'cash' ? '' : String(order.total)
  );
  const [printing, setPrinting] = useState<'customer' | 'kitchen' | 'both' | null>(null);

  const paid = parseFloat(customerPaidStr) || 0;
  const change = Math.max(0, paid - order.total);
  const paymentOk = paid >= order.total;

  const enrichedOrder: NewOrderData = useMemo(
    () => ({
      ...order,
      customerPaid: paid,
      changeAmount: change,
    }),
    [order, paid, change]
  );

  const customerHTML = useMemo(() => buildCustomerReceiptHTML(enrichedOrder), [enrichedOrder]);
  const kitchenHTML = useMemo(() => buildKitchenChitHTML(enrichedOrder), [enrichedOrder]);

  const handlePrintAndComplete = async (kind: 'customer' | 'both') => {
    if (!paymentOk) {
      toast.error(`Customer must pay at least ৳${order.total}`);
      return;
    }
    setPrinting(kind);
    try {
      // Execute concurrently to optimize speed
      const printPromise = printOrderAsync(enrichedOrder, kind);
      const completePromise = onPrintAndComplete(enrichedOrder, kind);

      const [ok] = await Promise.all([printPromise, completePromise]);
      if (!ok) {
        toast.error('Pop-up blocked — allow pop-ups and retry');
      }
    } finally {
      setPrinting(null);
    }
  };

  const handlePrintPending = async (kind: 'customer' | 'kitchen') => {
    setPrinting(kind);
    try {
      const ok = await printOrderAsync(enrichedOrder, kind);
      if (!ok) {
        toast.error('Pop-up blocked — allow pop-ups and retry');
      }
      onSubmitPending(enrichedOrder);
    } finally {
      setPrinting(null);
    }
  };

  const handlePrimaryPrint = () => {
    if (activeTab === 'payment') void handlePrintAndComplete('customer');
    else if (activeTab === 'kitchen') void handlePrintPending('kitchen');
    else void handlePrintPending('customer');
  };

  const primaryLabel =
    activeTab === 'payment'
      ? 'Print Receipt & Complete'
      : activeTab === 'kitchen'
        ? 'Print for Kitchen'
        : 'Print for Customer';

  const primaryPrinting =
    activeTab === 'payment' ? printing === 'customer' : printing === activeTab;

  const primaryDisabled = printing !== null || (activeTab === 'payment' && !paymentOk);

  const footerHint =
    activeTab === 'payment'
      ? 'Print & Complete sends customer + kitchen tickets and marks the order paid. Save Pending keeps it open for later.'
      : activeTab === 'kitchen'
        ? 'Sends kitchen chit to printer and saves order as pending — collect payment later.'
        : 'Prints customer receipt and saves order as pending — collect payment later.';

  const tabs = [
    { id: 'payment' as const, label: 'Payment', Icon: Banknote },
    { id: 'customer' as const, label: 'Receipt', Icon: ReceiptText },
    { id: 'kitchen' as const, label: 'Kitchen', Icon: UtensilsCrossed },
  ];

  const hasTable = order.tableNumber && order.tableNumber !== NO_TABLE;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/55 backdrop-blur-sm">
      <style>{RECEIPT_CSS}</style>
      <div className="bg-slate-50 rounded-t-3xl sm:rounded-3xl shadow-2xl w-full max-w-md max-h-[95vh] sm:max-h-[92vh] flex flex-col overflow-hidden border border-slate-200/80">
        <div className="relative bg-gradient-to-br from-emerald-600 via-emerald-700 to-slate-900 px-5 pt-5 pb-5 text-white shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors"
          >
            <X size={16} />
          </button>
          <div className="flex items-center gap-3 mb-4">
            <div className="w-11 h-11 bg-white/15 rounded-2xl flex items-center justify-center backdrop-blur-sm">
              <ReceiptText size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold leading-tight">Review Order</h2>
              <p className="text-xs text-emerald-100/90 font-medium">{order.orderNumber}</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              {
                label: 'Items',
                value: String(order.items.reduce((s, o) => s + o.quantity, 0)),
              },
              { label: 'Bill', value: `৳${order.total}` },
              {
                label: hasTable ? 'Table' : 'Channel',
                value: hasTable ? order.tableNumber : channelDisplayLabel(order),
              },
            ].map((s) => (
              <div
                key={s.label}
                className="bg-white/10 backdrop-blur-sm rounded-xl px-2 py-2 text-center border border-white/10"
              >
                <p className="text-[9px] opacity-80 uppercase tracking-wider">{s.label}</p>
                <p className="text-sm font-bold leading-snug truncate tabular-nums">{s.value}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="flex bg-white border-b border-slate-200 shrink-0 px-1 pt-1">
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex-1 py-3 text-xs font-bold flex items-center justify-center gap-1.5 rounded-t-xl transition-all ${
                activeTab === id
                  ? 'bg-slate-50 text-emerald-700 shadow-sm border border-b-0 border-slate-200 -mb-px'
                  : 'text-slate-400 hover:text-slate-600'
              }`}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar bg-slate-50/80">
          {activeTab === 'payment' && (
            <div className="p-4">
              <PaymentPanel
                billTotal={order.total}
                paymentMethod={order.paymentMethod}
                customerPaidStr={customerPaidStr}
                onPaidChange={setCustomerPaidStr}
                channelLabel={channelDisplayLabel(order)}
                discountAmount={order.discount > 0 ? order.discount : undefined}
              />
            </div>
          )}
          {activeTab === 'customer' && (
            <div className="p-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm mx-auto max-w-[300px]">
                <ReceiptPreview html={customerHTML} />
              </div>
            </div>
          )}
          {activeTab === 'kitchen' && (
            <div className="p-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm mx-auto max-w-[260px]">
                <ReceiptPreview html={kitchenHTML} />
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-slate-200 shrink-0 space-y-2.5 bg-white">
          {activeTab !== 'payment' && (
            <button
              type="button"
              disabled={primaryDisabled}
              onClick={handlePrimaryPrint}
              className="w-full flex items-center justify-center gap-2 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-sm transition-colors disabled:opacity-50 shadow-lg shadow-emerald-200/40"
            >
              {primaryPrinting ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Printer size={16} />
              )}
              {primaryLabel}
            </button>
          )}
          {activeTab === 'payment' ? (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={printing !== null || !paymentOk}
                onClick={() => void handlePrintAndComplete('both')}
                className="flex items-center justify-center gap-1.5 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-sm transition-colors disabled:opacity-50 shadow-lg shadow-emerald-200/40"
              >
                {printing === 'both' ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Printer size={13} />
                )}
                Print & Complete
              </button>
              <button
                type="button"
                disabled={printing !== null}
                onClick={() => onSubmitPending(order)}
                className="flex items-center justify-center gap-1.5 py-3.5 bg-slate-800 hover:bg-slate-900 text-white rounded-2xl font-bold text-sm transition-colors disabled:opacity-50"
              >
                <Send size={13} />
                Save Pending
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={printing !== null}
              onClick={() => onSubmitPending(order)}
              className="w-full flex items-center justify-center gap-1.5 py-2.5 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-semibold text-sm transition-colors disabled:opacity-50"
            >
              <Send size={13} />
              Submit Without Print
            </button>
          )}
          <p className="text-[10px] text-center text-slate-400 leading-relaxed px-2">
            {footerHint}
          </p>
        </div>
      </div>
    </div>
  );
}

// ─── Update (already-completed) Order Modal ──────────────────────────────────
// Editing an invoice that was already paid shouldn't re-collect payment — just
// let the cashier confirm the corrected items/total and choose whether a
// fresh receipt is needed.

function UpdateOrderModal({
  order,
  onClose,
  onUpdate,
  updating,
}: {
  order: NewOrderData;
  onClose: () => void;
  onUpdate: (order: NewOrderData, print: boolean) => Promise<void>;
  updating: 'reprint' | 'silent' | null;
}) {
  const hasTable = order.tableNumber && order.tableNumber !== NO_TABLE;
  const busy = updating !== null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/55 backdrop-blur-sm">
      <div className="bg-slate-50 rounded-t-3xl sm:rounded-3xl shadow-2xl w-full max-w-md max-h-[92vh] flex flex-col overflow-hidden border border-slate-200/80">
        <div className="relative bg-gradient-to-br from-indigo-600 via-indigo-700 to-slate-900 px-5 pt-5 pb-5 text-white shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors disabled:opacity-50"
          >
            <X size={16} />
          </button>
          <div className="flex items-center gap-3 mb-4">
            <div className="w-11 h-11 bg-white/15 rounded-2xl flex items-center justify-center backdrop-blur-sm">
              <ReceiptText size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold leading-tight">Update Order</h2>
              <p className="text-xs text-indigo-100/90 font-medium">{order.orderNumber}</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              {
                label: 'Items',
                value: String(order.items.reduce((s, o) => s + o.quantity, 0)),
              },
              { label: 'Bill', value: `৳${order.total}` },
              {
                label: hasTable ? 'Table' : 'Channel',
                value: hasTable ? order.tableNumber : channelDisplayLabel(order),
              },
            ].map((s) => (
              <div
                key={s.label}
                className="bg-white/10 backdrop-blur-sm rounded-xl px-2 py-2 text-center border border-white/10"
              >
                <p className="text-[9px] opacity-80 uppercase tracking-wider">{s.label}</p>
                <p className="text-sm font-bold leading-snug truncate tabular-nums">{s.value}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar bg-slate-50/80 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-slate-500 mb-1">
              Updated items
            </p>
            {expandOrderItems(order.items).map((oi, i) => (
              <div
                key={`${oi.menuItem.id}-${i}`}
                className="flex items-center justify-between text-sm gap-2"
              >
                <span className="text-slate-700 truncate">
                  {oi.quantity} × {oi.menuItem.name}
                  {oi.isGift && (
                    <span className="ml-1.5 text-[10px] font-bold text-emerald-600 uppercase">
                      Gift
                    </span>
                  )}
                </span>
                <span className="font-semibold text-slate-800 tabular-nums shrink-0">
                  {oi.isGift ? 'FREE' : `৳${oi.menuItem.price * oi.quantity}`}
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between text-sm font-bold text-slate-900 border-t border-slate-100 pt-2 mt-1">
              <span>Total</span>
              <span className="tabular-nums">৳{order.total}</span>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-slate-200 shrink-0 space-y-2.5 bg-white">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onUpdate(order, true)}
            className="w-full flex items-center justify-center gap-2 py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold text-sm transition-colors disabled:opacity-50 shadow-lg shadow-indigo-200/40"
          >
            {updating === 'reprint' ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Printer size={16} />
            )}
            Update &amp; Re-print Receipt
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onUpdate(order, false)}
            className="w-full flex items-center justify-center gap-1.5 py-3 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-semibold text-sm transition-colors disabled:opacity-50"
          >
            {updating === 'silent' ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Send size={13} />
            )}
            Update without Printing
          </button>
          <p className="text-[10px] text-center text-slate-400 leading-relaxed px-2">
            This invoice was already paid — updating saves the corrected items/total without
            collecting payment again.
          </p>
        </div>
      </div>
    </div>
  );
}

/** Fit this page below the dashboard header without guessing its height.
 * Only presentation sizing is changed; no global scrolling styles are modified.
 */
function useOrderViewport() {
  const pageRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    let frame = 0;
    let lastHeight = -1;

    const measure = () => {
      const viewport = window.visualViewport;
      const viewportBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      let top = page.getBoundingClientRect().top;
      let bottomSpace = 12;

      // Include shell padding and normalize any pre-existing ancestor scroll.
      for (let parent = page.parentElement; parent; parent = parent.parentElement) {
        top += parent.scrollTop;
        const styles = window.getComputedStyle(parent);
        bottomSpace += parseFloat(styles.paddingBottom) || 0;
      }
      const height = Math.max(0, Math.floor(viewportBottom - top - bottomSpace));
      // Small viewports need document flow so wrapped categories and forms remain reachable.
      const items = page.querySelector<HTMLElement>('[data-pos-items]');
      const cart = items?.parentElement;
      const form = items?.nextElementSibling as HTMLElement | null;
      const checkout = form?.nextElementSibling as HTMLElement | null;
      const controlsHeight =
        cart && cart.getClientRects().length
          ? (cart.firstElementChild as HTMLElement).offsetHeight +
            (form?.offsetHeight ?? 0) +
            (checkout?.offsetHeight ?? 0) +
            128
          : 0;
      page.dataset.posFlow =
        height < Math.max(560, controlsHeight) || page.clientWidth < 420 ? 'true' : 'false';
      if (height !== lastHeight) {
        page.style.setProperty('--order-page-height', `${height}px`);
        lastHeight = height;
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    measure();
    const observer = new ResizeObserver(schedule);
    if (page.parentElement) observer.observe(page.parentElement);
    const items = page.querySelector('[data-pos-items]');
    if (items?.nextElementSibling) observer.observe(items.nextElementSibling);
    if (items?.nextElementSibling?.nextElementSibling) {
      observer.observe(items.nextElementSibling.nextElementSibling);
    }
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, []);

  return pageRef;
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function NewOrder() {
  const pageRef = useOrderViewport();
  const canMutate = useCanMutate();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { refreshTransactions, transactions, deleteTransaction } = useERP();

  const [catalog, setCatalog] = useState<MenuItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<MenuCategory | 'All'>('All');

  const [customerName, setCustomerName] = useState('');
  const [tableNumber, setTableNumber] = useState<string>(NO_TABLE);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank' | 'bkash'>('cash');
  const [channel, setChannel] = useState<'in_store' | 'takeaway' | 'delivery'>('in_store');
  const [deliveryPlatform, setDeliveryPlatform] = useState<'foodpanda' | 'foodi'>('foodpanda');

  const [discountType, setDiscountType] = useState<DiscountType>('flat');
  const [discountStr, setDiscountStr] = useState('');

  const [draftOrder, setDraftOrder] = useState<NewOrderData | null>(null);
  const [addonTargetId, setAddonTargetId] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() => isPosOnline());
  const [offlineQueueCount, setOfflineQueueCount] = useState(() => getOfflineQueueCount());

  // ── Editing an existing invoice (pending resume, or completed order edit from
  // Order History) — resume/complete/delete from this page ──
  const [editingSale, setEditingSale] = useState<{
    id: string;
    orderNumber: string;
    /** Status the order had when editing started — decides which finish flow
     * to show: pending orders still collect payment; completed orders just
     * offer "re-print or not". */
    originalStatus: 'pending' | 'completed';
    /** True when opened via Order History's Edit button (?editOrder=) — we
     * navigate back there once the update is saved. */
    fromOrderHistory: boolean;
  } | null>(null);
  const [pendingDrawerOpen, setPendingDrawerOpen] = useState(false);
  const [payingPendingTx, setPayingPendingTx] = useState<Transaction | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<Transaction | null>(null);
  const [showPendingDeleteAuth, setShowPendingDeleteAuth] = useState(false);

  const [mobileView, setMobileView] = useState<'menu' | 'cart'>('menu');
  const [currentPage, setCurrentPage] = useState(1);
  const [isDesktopView, setIsDesktopView] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1280px)');
    const handleChange = (e: MediaQueryListEvent) => setIsDesktopView(e.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    clearLegacyPosStorage();
    menuService
      .getAll({ available: true })
      .then(setCatalog)
      .catch(() => toast.error('Failed to load menu from server'))
      .finally(() => setCatalogLoading(false));
  }, []);

  useEffect(() => {
    const refresh = () => {
      setIsOnline(isPosOnline());
      setOfflineQueueCount(getOfflineQueueCount());
    };
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, []);

  const filteredCatalog = useMemo(() => {
    let items = catalog;
    if (selectedCategory !== 'All') items = items.filter((i) => i.category === selectedCategory);
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      items = items.filter(
        (i) => i.name.toLowerCase().includes(q) || i.category.toLowerCase().includes(q)
      );
    }
    return items;
  }, [catalog, selectedCategory, searchQuery]);

  const [paginationResetKey, setPaginationResetKey] = useState({ searchQuery, selectedCategory });
  if (
    paginationResetKey.searchQuery !== searchQuery ||
    paginationResetKey.selectedCategory !== selectedCategory
  ) {
    setPaginationResetKey({ searchQuery, selectedCategory });
    setCurrentPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(filteredCatalog.length / ITEMS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedCatalog = useMemo(
    () => filteredCatalog.slice((safePage - 1) * ITEMS_PER_PAGE, safePage * ITEMS_PER_PAGE),
    [filteredCatalog, safePage]
  );

  const productsToShow = isDesktopView ? filteredCatalog : paginatedCatalog;

  const getQty = useCallback(
    (id: string) => orderItems.find((o) => o.menuItem.id === id)?.quantity ?? 0,
    [orderItems]
  );

  const addItem = useCallback((item: MenuItem) => {
    setOrderItems((prev) => {
      const ex = prev.find((o) => o.menuItem.id === item.id);
      if (ex) {
        return prev.map((o) => {
          if (o.menuItem.id !== item.id) return o;
          const nextQty = o.quantity + 1;
          const giftQty = getGiftQuantity(o);
          return {
            ...o,
            quantity: nextQty,
            giftQuantity: giftQty,
            isGift: giftQty === nextQty,
          };
        });
      }
      return [...prev, { menuItem: item, quantity: 1, isGift: false, giftQuantity: 0, addons: [] }];
    });
  }, []);

  const increment = useCallback((id: string) => {
    setOrderItems((prev) =>
      prev.map((o) => {
        if (o.menuItem.id !== id) return o;
        const nextQty = o.quantity + 1;
        const giftQty = getGiftQuantity(o);
        return {
          ...o,
          quantity: nextQty,
          giftQuantity: giftQty,
          isGift: giftQty === nextQty,
        };
      })
    );
  }, []);

  const decrement = useCallback((id: string) => {
    setOrderItems((prev) => {
      const oi = prev.find((o) => o.menuItem.id === id);
      if (!oi) return prev;
      if (oi.quantity === 1) return prev.filter((o) => o.menuItem.id !== id);
      return prev.map((o) => {
        if (o.menuItem.id !== id) return o;
        const nextQty = o.quantity - 1;
        const nextGiftQty = Math.min(getGiftQuantity(o), nextQty);
        return {
          ...o,
          quantity: nextQty,
          giftQuantity: nextGiftQty,
          isGift: nextGiftQty === nextQty && nextQty > 0,
        };
      });
    });
  }, []);

  const removeItem = useCallback((id: string) => {
    setOrderItems((prev) => prev.filter((o) => o.menuItem.id !== id));
  }, []);

  const toggleGift = useCallback((id: string) => {
    setOrderItems((prev) =>
      prev.map((o) => {
        if (o.menuItem.id !== id) return o;
        const currentGiftQty = getGiftQuantity(o);
        const nextGiftQty = currentGiftQty > 0 ? 0 : 1;
        return {
          ...o,
          giftQuantity: nextGiftQty,
          isGift: nextGiftQty === o.quantity && o.quantity > 0,
        };
      })
    );
  }, []);

  const changeGiftQty = useCallback((id: string, nextGiftQty: number) => {
    setOrderItems((prev) =>
      prev.map((o) => {
        if (o.menuItem.id !== id) return o;
        const clamped = Math.min(Math.max(0, nextGiftQty), o.quantity);
        return {
          ...o,
          giftQuantity: clamped,
          isGift: clamped === o.quantity && o.quantity > 0,
        };
      })
    );
  }, []);

  const handleAddAddon = useCallback(
    (addon: MenuItem) => {
      if (!addonTargetId) return;
      setOrderItems((prev) =>
        prev.map((o) => {
          if (o.menuItem.id === addonTargetId) {
            return { ...o, addons: [...(o.addons || []), addon] };
          }
          return o;
        })
      );
      setAddonTargetId(null);
    },
    [addonTargetId]
  );

  const handleRemoveAddon = useCallback((itemId: string, addonIdx: number) => {
    setOrderItems((prev) =>
      prev.map((o) => {
        if (o.menuItem.id === itemId && o.addons) {
          const newAddons = [...o.addons];
          newAddons.splice(addonIdx, 1);
          return { ...o, addons: newAddons };
        }
        return o;
      })
    );
  }, []);

  const clearCart = useCallback(() => setOrderItems([]), []);

  const discountValue = parseFloat(discountStr) || 0;
  const { subtotal, discount, total, totalItems } = useMemo(
    () => computeOrderTotals(orderItems, discountType, discountValue),
    [orderItems, discountType, discountValue]
  );

  // ── Validation ──
  // Re-enabled Table Selection for both Dine-In and Takeaway seamlessly
  const needsTable = channel === 'in_store' || channel === 'takeaway';
  const tableMissing = needsTable && (!tableNumber || tableNumber === NO_TABLE);
  const canComplete = orderItems.length > 0 && !tableMissing;

  const resetPos = useCallback(() => {
    setDraftOrder(null);
    setOrderItems([]);
    setCustomerName('');
    setTableNumber(NO_TABLE);
    setDiscountStr('');
    setDiscountType('flat');
    setPaymentMethod('cash');
    setChannel('in_store');
    setDeliveryPlatform('foodpanda');
    setMobileView('menu');
    setEditingSale(null);
  }, []);

  // ── Pending orders visible on this page (any date — not just today) ──
  const pendingOrders = useMemo(
    () =>
      transactions
        .filter((t) => t.type === 'sale' && t.receiptStatus === 'pending')
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    [transactions]
  );

  const saveOrder = useCallback(
    async (order: NewOrderData, status: 'completed' | 'pending'): Promise<'posted' | 'queued'> => {
      if (editingSale) {
        // Editing/resuming a pending order updates the same record instead of
        // creating a duplicate — orderNumber/id are preserved by buildDraftOrder.
        await salesService.update(editingSale.id, orderToSalePayload(order, status));
        refreshTransactions().catch(console.error);
        return 'posted';
      }
      const result = await persistPosOrder(order, status);
      if (result === 'queued') {
        setOfflineQueueCount(getOfflineQueueCount());
      } else {
        // Optimized: Refresh transactions without awaiting, keeping the UI instantly responsive
        refreshTransactions().catch(console.error);
      }
      return result;
    },
    [refreshTransactions, editingSale]
  );

  const handleResumeOrder = useCallback(
    (tx: Transaction, opts?: { fromOrderHistory?: boolean }): boolean => {
      const draft = transactionToOrder(tx);
      if (!draft) {
        toast.error('This order cannot be edited — line items are missing');
        return false;
      }
      // Re-associate with the live catalog by id where possible so price/
      // category/availability reflect the current menu, not just the snapshot.
      const hydratedItems: OrderItem[] = draft.items.map((oi) => {
        const live = catalog.find((c) => c.id === oi.menuItem.id);
        return live ? { ...oi, menuItem: live } : oi;
      });
      const originalStatus: 'pending' | 'completed' =
        tx.receiptStatus === 'pending' ? 'pending' : 'completed';
      setOrderItems(hydratedItems);
      setCustomerName(draft.customerName);
      setTableNumber(
        draft.tableNumber && draft.tableNumber !== NO_TABLE ? draft.tableNumber : NO_TABLE
      );
      setPaymentMethod(draft.paymentMethod);
      setChannel(draft.channel);
      setDeliveryPlatform(draft.deliveryPlatform ?? 'foodpanda');
      setDiscountType(draft.discountType ?? 'flat');
      setDiscountStr(draft.discountValue ? String(draft.discountValue) : '');
      setEditingSale({
        id: tx.id,
        orderNumber: tx.orderNumber ?? draft.orderNumber,
        originalStatus,
        fromOrderHistory: Boolean(opts?.fromOrderHistory),
      });
      setPendingDrawerOpen(false);
      setMobileView('cart');
      toast.message(
        originalStatus === 'pending'
          ? `Editing pending order ${orderLabel(tx)}`
          : `Editing order ${orderLabel(tx)}`,
        {
          description:
            originalStatus === 'pending'
              ? 'Adjust items, then Save Pending or Complete Order.'
              : 'Adjust items, then choose to re-print or update without printing.',
        }
      );
      return true;
    },
    [catalog]
  );

  // ── Deep-link from Order History: /new-order?editOrder=<transactionId> ──
  const editOrderParam = searchParams.get('editOrder');
  useEffect(() => {
    if (!editOrderParam || catalogLoading) return;
    const tx = transactions.find((t) => t.id === editOrderParam);
    if (!tx) {
      toast.error('That order could not be found');
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('editOrder');
        return next;
      });
      return;
    }
    handleResumeOrder(tx, { fromOrderHistory: true });
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('editOrder');
        return next;
      },
      { replace: true }
    );
    // Only re-run when the param itself changes — handleResumeOrder/transactions
    // are stable-ish but we don't want catalog hydration ticks to re-trigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editOrderParam, catalogLoading]);

  const handleCompletePendingPayment = useCallback(
    async (
      updated: Transaction,
      payment: { method: PaymentMethod; customerPaid: number; changeAmount: number }
    ) => {
      try {
        await salesService.update(updated.id, transactionToSaleUpdate(updated, payment));
        await refreshTransactions();
        toast.success(`Payment received · ${orderLabel(updated)} completed`);
        setPayingPendingTx(null);
      } catch {
        toast.error('Failed to complete payment');
      }
    },
    [refreshTransactions]
  );

  const requestDeletePending = useCallback((tx: Transaction) => {
    setDeleteCandidate(tx);
    setShowPendingDeleteAuth(true);
  }, []);

  const confirmDeletePending = useCallback(async () => {
    if (!deleteCandidate) return;
    const tx = deleteCandidate;
    try {
      await deleteTransaction(tx.id);
      if (editingSale?.id === tx.id) resetPos();
      toast.success(`Pending order ${orderLabel(tx)} deleted`);
    } catch {
      toast.error('Failed to delete pending order');
    } finally {
      setDeleteCandidate(null);
    }
  }, [deleteCandidate, deleteTransaction, editingSale, resetPos]);

  const orderSavedMessage = useCallback(
    (order: NewOrderData, status: 'completed' | 'pending', result: 'posted' | 'queued') => {
      if (result === 'queued') {
        return `Order ${order.orderNumber} saved offline — sync from Sales Sync when online`;
      }
      if (status === 'completed') {
        return `Order ${order.orderNumber} completed · ৳${order.total}`;
      }
      return `Order ${order.orderNumber} saved as pending`;
    },
    []
  );

  const handleOpenCompletion = useCallback(() => {
    if (!canMutate) {
      notifyReadOnlyBlocked();
      return;
    }
    if (orderItems.length === 0) {
      toast.error('Add at least one item to the order');
      return;
    }
    if (needsTable && (!tableNumber || tableNumber === NO_TABLE)) {
      toast.error(`Select a table to complete a ${CHANNEL_LABELS[channel]} order`);
      return;
    }
    const draft = buildDraftOrder({
      items: orderItems,
      customerName,
      tableNumber,
      paymentMethod,
      channel,
      deliveryPlatform,
      discountType,
      discountValue,
      existingId: editingSale?.id,
      existingOrderNumber: editingSale?.orderNumber,
    });
    // Already-paid invoices being corrected shouldn't show a stale ৳0-paid /
    // ৳0-change on the re-printed receipt — assume the corrected total was
    // settled exactly (no cash re-collection UI for this flow).
    setDraftOrder(
      editingSale?.originalStatus === 'completed'
        ? { ...draft, customerPaid: draft.total, changeAmount: 0 }
        : draft
    );
  }, [
    canMutate,
    orderItems,
    customerName,
    tableNumber,
    paymentMethod,
    channel,
    deliveryPlatform,
    discountType,
    discountValue,
    needsTable,
    editingSale,
  ]);

  const handlePrintAndComplete = useCallback(
    async (order: NewOrderData, kind: 'customer' | 'both') => {
      const backToOrderHistory = editingSale?.fromOrderHistory;
      const result = await saveOrder(order, 'completed');
      toast.success(orderSavedMessage(order, 'completed', result), {
        description:
          result === 'queued' ? `${getOfflineQueueCount()} receipt(s) waiting to sync` : undefined,
      });
      resetPos();
      if (backToOrderHistory) navigate('/dashboard/order-history');
      void kind;
    },
    [saveOrder, resetPos, orderSavedMessage, editingSale, navigate]
  );

  const handleSubmitPending = useCallback(
    async (order: NewOrderData) => {
      const backToOrderHistory = editingSale?.fromOrderHistory;
      const result = await saveOrder(order, 'pending');
      toast.success(orderSavedMessage(order, 'pending', result), {
        description:
          result === 'queued' ? `${getOfflineQueueCount()} receipt(s) waiting to sync` : undefined,
      });
      resetPos();
      if (backToOrderHistory) navigate('/dashboard/order-history');
    },
    [saveOrder, resetPos, orderSavedMessage, editingSale, navigate]
  );

  const [updatingOrder, setUpdatingOrder] = useState<'reprint' | 'silent' | null>(null);

  /** Finish editing an already-completed invoice — no payment re-collection,
   * just "did the total/items change, and do you want a fresh receipt?" */
  const handleUpdateExistingOrder = useCallback(
    async (order: NewOrderData, print: boolean) => {
      const backToOrderHistory = editingSale?.fromOrderHistory;
      setUpdatingOrder(print ? 'reprint' : 'silent');
      try {
        await saveOrder(order, 'completed');
        if (print) {
          const ok = await printOrderAsync(order, 'customer');
          if (!ok) toast.error('Pop-up blocked — allow pop-ups and retry printing');
        }
        toast.success(`Order ${order.orderNumber} updated${print ? ' · receipt re-printed' : ''}`);
        setDraftOrder(null);
        resetPos();
        if (backToOrderHistory) navigate('/dashboard/order-history');
      } catch {
        toast.error('Failed to update order');
      } finally {
        setUpdatingOrder(null);
      }
    },
    [saveOrder, resetPos, editingSale, navigate]
  );

  const showMobileCartBar = mobileView === 'menu' && totalItems > 0;

  return (
    <div
      ref={pageRef}
      className="[&_button:focus-visible]:outline [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-amber-600 [&_button:focus-visible]:outline-offset-2 flex flex-col gap-3 min-h-0 min-w-0 h-[var(--order-page-height,60dvh)] overflow-hidden [&[data-pos-flow=true]]:h-auto [&[data-pos-flow=true]]:overflow-visible [&[data-pos-flow=true]_[data-pos-workspace]]:flex-none [&[data-pos-flow=true]_[data-pos-workspace]]:overflow-visible [&[data-pos-flow=true]_[data-pos-catalog]]:flex-none [&[data-pos-flow=true]_[data-pos-catalog]]:xl:flex-[3] [&[data-pos-flow=true]_[data-pos-catalog]]:overflow-visible [&[data-pos-flow=true]_[data-pos-products]]:flex-none [&[data-pos-flow=true]_[data-pos-products]]:overflow-visible [&[data-pos-flow=true]_[data-pos-cart]]:h-auto [&[data-pos-flow=true]_[data-pos-cart]]:self-start [&[data-pos-flow=true]_[data-pos-cart]]:max-h-none [&[data-pos-flow=true]_[data-pos-items]]:flex-none [&[data-pos-flow=true]_[data-pos-items]]:h-56 [&[data-pos-flow=true]_[data-pos-mobile-bar]]:sticky [&[data-pos-flow=true]_[data-pos-mobile-bar]]:bottom-2"
    >
      {(!isOnline || editingSale) && (
        <div className="flex flex-col sm:flex-row gap-2 shrink-0 max-h-[25%] overflow-y-auto">
          {!isOnline && (
            <div
              role="status"
              className="flex-1 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900"
            >
              <WifiOff size={16} className="shrink-0 text-amber-700" />
              <span>
                <strong>Offline mode</strong> — orders are saved locally and upload from{' '}
                <strong>Sales Sync</strong> when Wi-Fi returns.
                {offlineQueueCount > 0 && (
                  <span className="ml-1 font-semibold">({offlineQueueCount} waiting)</span>
                )}
              </span>
            </div>
          )}

          {editingSale && (
            <div className="flex-1 flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900">
              <span className="flex items-center gap-2 min-w-0">
                <ReceiptText size={16} className="shrink-0 text-blue-700" />
                <span className="truncate">
                  Editing {editingSale.originalStatus === 'pending' ? 'pending ' : ''}order{' '}
                  <strong>{editingSale.orderNumber}</strong>
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  resetPos();
                  if (editingSale.fromOrderHistory) navigate('/dashboard/order-history');
                }}
                className="shrink-0 text-xs font-bold text-blue-700 hover:text-blue-900 underline underline-offset-2"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      <div
        data-pos-workspace
        className="min-w-0 flex flex-col xl:flex-row gap-4 flex-1 min-h-0 overflow-hidden"
      >
        {/* ── LEFT: Product Browser (60%) ── */}
        <div
          data-pos-catalog
          className={`flex-[3] xl:basis-0 min-w-0 flex-col gap-3 overflow-hidden min-h-0 ${
            mobileView === 'menu' ? 'flex' : 'hidden xl:flex'
          }`}
        >
          {pendingOrders.length > 0 && (
            <button
              type="button"
              onClick={() => setPendingDrawerOpen(true)}
              className="self-start shrink-0 flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-100 hover:bg-amber-200/80 px-4 py-2.5 text-sm font-bold text-amber-800 transition-colors"
            >
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-500 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-600" />
              </span>
              Pending Orders ({pendingOrders.length})
            </button>
          )}
          <div className="shrink-0">
            <h1 className="text-lg font-bold tracking-tight text-slate-900">Add items</h1>
            <p className="text-xs text-erp-secondary">
              {catalogLoading
                ? 'Loading menu…'
                : `${filteredCatalog.length} products · Tap to add to your order`}
            </p>
          </div>

          <div className="relative shrink-0">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search products by name or category"
              placeholder="Search products by name..."
              className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-200 bg-white text-base sm:text-sm outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 transition-all"
            />
            {searchQuery && (
              <button
                aria-label="Clear product search"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div
            className="flex flex-wrap gap-1.5 shrink-0 pb-1 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:break-words [&_button]:min-h-[34px] [&_button]:py-1.5 [@media(pointer:coarse)]:[&_button]:min-h-10"
            aria-label="Product categories"
          >
            <button
              aria-pressed={selectedCategory === 'All'}
              onClick={() => setSelectedCategory('All')}
              className={`px-3 py-1 rounded-full text-xs font-semibold transition-all ${
                selectedCategory === 'All'
                  ? 'bg-amber-100 text-amber-800 shadow-sm'
                  : 'bg-white border border-slate-200 text-slate-600 hover:border-slate-300'
              }`}
            >
              All
            </button>
            {ALL_CATEGORIES.map((cat) => {
              const isActive = selectedCategory === cat;
              const style = CATEGORY_STYLES[cat];
              return (
                <button
                  key={cat}
                  aria-pressed={isActive}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-all ${
                    isActive
                      ? style.badge
                      : 'bg-white border border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div
            data-pos-products
            className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar pr-1 [scrollbar-gutter:stable]"
          >
            {filteredCatalog.length > 0 ? (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] content-start gap-2.5 pt-2 pl-2 pr-1 pb-5">
                {productsToShow.map((item) => (
                  <OrderProductCard
                    key={item.id}
                    item={item}
                    qty={getQty(item.id)}
                    onAdd={addItem}
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center h-40 text-center">
                <Package2 size={36} className="text-slate-300 mb-2" />
                <p className="text-sm font-semibold text-slate-500">
                  {catalogLoading ? 'Loading menu…' : 'No items found'}
                </p>
              </div>
            )}
          </div>

          {!isDesktopView && filteredCatalog.length > ITEMS_PER_PAGE && (
            <div className="shrink-0 flex items-center justify-between gap-2 pt-1 pb-1">
              <button
                type="button"
                onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                disabled={safePage === 1}
                className="flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:border-slate-300 transition-all"
              >
                <ChevronLeft size={14} /> Prev
              </button>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                Page {safePage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage === totalPages}
                className="flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:border-slate-300 transition-all"
              >
                Next <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>

        {/* ── RIGHT: Order Cart (40%) ── */}
        <div
          data-pos-cart
          className={`h-full max-h-full w-full min-w-0 xl:min-w-[340px] xl:flex-[2] xl:basis-0 shrink min-h-0 bg-white rounded-2xl border border-slate-200 shadow-sm flex-col overflow-hidden ${
            mobileView === 'cart' ? 'flex' : 'hidden xl:flex'
          }`}
        >
          <div className="px-4 max-[480px]:px-2 py-3 [@media(max-height:700px)]:py-2 border-b border-slate-100 bg-slate-50 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileView('menu')}
                className="xl:hidden -ml-1.5 p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 transition-colors"
                aria-label="Back to menu"
              >
                <ArrowLeft size={16} />
              </button>
              <ShoppingCart size={18} className="text-emerald-600 max-[480px]:hidden" />
              <span className="whitespace-nowrap font-bold text-slate-900 text-sm">
                Current Order
              </span>
              {totalItems > 0 && (
                <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold min-w-6 px-1 h-6 rounded-full flex items-center justify-center">
                  {totalItems}
                </span>
              )}
            </div>
            {orderItems.length > 0 && (
              <button
                type="button"
                aria-label="Clear cart"
                onClick={clearCart}
                className="text-xs text-red-400 hover:text-red-500 font-semibold flex items-center gap-1 transition-colors"
              >
                <Trash2 size={13} />{' '}
                <span className="whitespace-nowrap">
                  Clear<span className="max-[480px]:hidden"> cart</span>
                </span>
              </button>
            )}
          </div>

          {/* Only selected items scroll. The form and checkout are fixed siblings. */}
          <div
            data-pos-items
            role="region"
            aria-label="Selected order items"
            tabIndex={0}
            className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] custom-scrollbar px-4 max-[480px]:px-2 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-amber-500"
          >
            {orderItems.length === 0 ? (
              <div className="min-h-24 flex items-center justify-center gap-3 text-left py-5">
                <ShoppingCart size={28} className="text-amber-500 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-slate-700">Start your order</p>
                  <p className="text-xs text-slate-500 mt-1">Tap a product to add it here</p>
                </div>
              </div>
            ) : (
              orderItems.map((oi) => (
                <CartItemRow
                  key={oi.menuItem.id}
                  orderItem={oi}
                  onIncrement={() => increment(oi.menuItem.id)}
                  onDecrement={() => decrement(oi.menuItem.id)}
                  onRemove={() => removeItem(oi.menuItem.id)}
                  onToggleGift={() => toggleGift(oi.menuItem.id)}
                  onChangeGiftQty={(qty) => changeGiftQty(oi.menuItem.id, qty)}
                  onAddAddon={() => setAddonTargetId(oi.menuItem.id)}
                  onRemoveAddon={(idx) => handleRemoveAddon(oi.menuItem.id, idx)}
                />
              ))
            )}
          </div>

          <div className="shrink-0 bg-white [&_input]:min-h-9 [&_input]:text-base sm:[&_input]:text-[13px] [&_select]:min-h-9 [&_select]:text-base sm:[&_select]:text-[13px] [&_button]:min-h-9 border-t border-slate-100 px-3.5 pt-2.5 pb-2 space-y-2 [@media(max-height:700px)]:space-y-1.5 [@media(max-height:700px)]:[&_input]:min-h-8 [@media(max-height:700px)]:[&_select]:min-h-8 [@media(max-height:700px)]:[&_button]:min-h-8 [@media(max-height:700px)]:[&_input]:py-1.5 [@media(max-height:700px)]:[&_select]:py-1.5 [@media(max-height:700px)]:[&_button]:py-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Order details
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { val: 'in_store', label: 'Dine In', Icon: Store },
                  { val: 'takeaway', label: 'Takeaway', Icon: Coffee },
                  { val: 'delivery', label: 'Delivery', Icon: Bike },
                ] as const
              ).map(({ val, label, Icon }) => (
                <button
                  key={val}
                  aria-pressed={channel === val}
                  type="button"
                  onClick={() => setChannel(val)}
                  className={`flex items-center justify-center gap-1.5 py-2 rounded-xl border text-[11px] font-semibold transition-all ${
                    channel === val
                      ? 'border-amber-400 bg-amber-50 text-amber-700'
                      : 'border-slate-200 text-slate-500 hover:border-slate-300'
                  }`}
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>

            {channel === 'delivery' && (
              <p
                title="Use this for delivery tickets taken at the till. Record platform invoice payouts in Delivery Payouts to avoid double-counting."
                className="text-[10px] text-slate-500 leading-relaxed -mt-1"
              >
                Till tickets only. Platform payouts → Delivery Payouts.
              </p>
            )}

            <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-2">
              <div className="relative">
                <User
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  aria-label="Customer name (optional)"
                  placeholder="Customer (optional)"
                  className="w-full min-w-0 pl-7 pr-2 py-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 transition-all"
                />
              </div>

              {channel === 'delivery' && (
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { val: 'foodpanda', label: 'Foodpanda', dot: 'bg-orange-400' },
                      { val: 'foodi', label: 'Foodi', dot: 'bg-violet-400' },
                    ] as const
                  ).map(({ val, label, dot }) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={deliveryPlatform === val}
                      onClick={() => setDeliveryPlatform(val)}
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-all ${
                        deliveryPlatform === val
                          ? 'border-amber-400 bg-amber-50 text-amber-700'
                          : 'border-slate-200 text-slate-500 hover:border-slate-300'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 [@media(max-height:700px)]:hidden ${dot}`}
                      />
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {needsTable && (
                <div className="relative">
                  <ChevronDown
                    size={12}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  />
                  <select
                    aria-label="Table (required)"
                    aria-invalid={tableMissing}
                    aria-describedby={tableMissing ? 'pos-table-hint' : undefined}
                    value={tableNumber}
                    onChange={(e) => setTableNumber(e.target.value)}
                    className={`w-full min-w-0 pl-2.5 pr-7 py-2 rounded-xl border text-xs outline-none transition-all appearance-none bg-white ${
                      tableMissing
                        ? 'border-red-300 text-red-600 focus:border-red-400 focus:ring-2 focus:ring-red-100'
                        : 'border-slate-200 focus:border-amber-400 focus:ring-2 focus:ring-amber-100'
                    }`}
                  >
                    <option value={NO_TABLE}>Select table *</option>
                    {TABLE_OPTIONS.filter((opt) => opt !== NO_TABLE).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {tableMissing && (
              <p
                id="pos-table-hint"
                className="flex items-center gap-1 text-[11px] text-red-500 font-medium -mt-1"
              >
                <AlertCircle size={11} /> Table selection is required for {CHANNEL_LABELS[channel]}
              </p>
            )}

            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Payment &amp; discount
            </p>
            <div className="grid gap-2 [@media(min-width:640px)_and_(max-height:700px)]:grid-cols-2 [@media(max-height:700px)]:gap-1.5">
              <select
                aria-label="Payment method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}
                className="hidden [@media(min-width:640px)_and_(max-height:700px)]:block w-full min-w-0 rounded-xl border border-slate-200 bg-white px-2 text-xs outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
              >
                <option value="cash">Cash</option>
                <option value="bkash">bKash</option>
                <option value="bank">Card</option>
              </select>
              <div className="grid grid-cols-3 gap-1.5 [@media(min-width:640px)_and_(max-height:700px)]:hidden">
                {(
                  [
                    { val: 'cash', label: 'Cash', Icon: Banknote },
                    { val: 'bkash', label: 'bKash', Icon: Smartphone },
                    { val: 'bank', label: 'Card', Icon: Landmark },
                  ] as const
                ).map(({ val, label, Icon }) => (
                  <button
                    key={val}
                    aria-pressed={paymentMethod === val}
                    type="button"
                    onClick={() => setPaymentMethod(val)}
                    className={`flex items-center justify-center gap-1 py-2 rounded-xl border text-[11px] font-semibold transition-all ${
                      paymentMethod === val
                        ? 'border-emerald-400 bg-emerald-50 text-emerald-700'
                        : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <Icon size={12} className="[@media(max-height:700px)]:hidden" />
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-stretch gap-2">
                <div className="flex rounded-xl border border-slate-200 overflow-hidden shrink-0">
                  {(
                    [
                      { val: 'flat', label: '৳' },
                      { val: 'percent', label: '%' },
                    ] as const
                  ).map(({ val, label }) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={discountType === val}
                      onClick={() => setDiscountType(val)}
                      className={`w-9 [@media(max-height:700px)]:w-7 text-sm font-bold transition-all ${
                        discountType === val
                          ? 'bg-amber-500 text-white'
                          : 'bg-white text-slate-500 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="relative flex-1 min-w-0">
                  <Tag
                    size={12}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none [@media(max-height:700px)]:hidden"
                  />
                  <input
                    type="number"
                    min="0"
                    max={discountType === 'percent' ? 100 : undefined}
                    aria-label={
                      discountType === 'percent' ? 'Discount percentage' : 'Discount amount in taka'
                    }
                    value={discountStr}
                    onChange={(e) => setDiscountStr(e.target.value)}
                    placeholder={discountType === 'percent' ? 'Percent' : 'Amount'}
                    className="w-full pl-7 pr-3 [@media(max-height:700px)]:pl-2 [@media(max-height:700px)]:pr-1 py-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 transition-all"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Details, payment and checkout never move when the item list scrolls. */}
          <div className="relative z-[1] shadow-[0_-6px_16px_rgb(15_23_42_/_0.04)] !pb-[max(10px,env(safe-area-inset-bottom))] border-t border-slate-200 px-3.5 pt-2 space-y-2 bg-white shrink-0 [@media(max-height:700px)]:space-y-1.5 [@media(max-height:700px)]:[&>button]:py-2">
            <div className="bg-slate-50 rounded-xl p-2.5 space-y-1 [@media(max-height:700px)]:p-2">
              <div className="flex justify-between text-xs text-slate-500">
                <span>
                  Subtotal ({totalItems} item{totalItems !== 1 ? 's' : ''})
                </span>
                <span className="tabular-nums">৳{subtotal}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-xs text-emerald-600 font-medium">
                  <span>
                    Discount
                    {discountType === 'percent' && discountValue > 0
                      ? ` (${Math.min(discountValue, 100)}%)`
                      : ''}
                  </span>
                  <span className="tabular-nums">−৳{discount}</span>
                </div>
              )}
              <div className="flex justify-between text-lg font-bold text-slate-800 border-t border-slate-200 pt-1.5">
                <span>Total payable</span>
                <span className="tabular-nums text-emerald-700">৳{total}</span>
              </div>
            </div>

            <button
              type="button"
              aria-describedby={tableMissing ? 'pos-table-hint' : undefined}
              onClick={handleOpenCompletion}
              disabled={!canComplete || !canMutate}
              className={`w-full py-3.5 rounded-2xl font-bold text-base flex items-center justify-center gap-2 transition-all ${
                canComplete && canMutate
                  ? 'bg-gradient-to-br from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 text-white shadow-lg shadow-emerald-200/60 active:scale-[0.98]'
                  : 'bg-slate-100 text-slate-400 cursor-not-allowed'
              }`}
            >
              <CheckCircle2 size={18} />
              {!canMutate
                ? 'Preview Only'
                : editingSale?.originalStatus === 'completed'
                  ? 'Update Order'
                  : 'Complete Order'}
            </button>
            {!canMutate && (
              <p className="text-[11px] text-center text-slate-400 mt-2 leading-relaxed">
                You can build a cart to explore the flow. Sign in as Owner or Manager to complete
                orders.
              </p>
            )}
          </div>
        </div>

        {showMobileCartBar && (
          <button
            type="button"
            onClick={() => setMobileView('cart')}
            data-pos-mobile-bar
            className="xl:hidden shrink-0 flex items-center justify-between gap-3 bg-slate-900 text-white rounded-2xl px-4 py-3.5 shadow-sm active:scale-[0.98] transition-transform"
          >
            <span className="flex items-center gap-2.5">
              <span className="relative shrink-0">
                <ShoppingCart size={18} />
                <span className="absolute -top-2 -right-2 bg-amber-500 text-white text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center">
                  {totalItems}
                </span>
              </span>
              <span className="text-sm font-semibold">Review order</span>
            </span>
            <span className="text-sm font-bold tabular-nums">৳{total}</span>
          </button>
        )}

        {draftOrder && editingSale?.originalStatus === 'completed' ? (
          <UpdateOrderModal
            order={draftOrder}
            onClose={() => setDraftOrder(null)}
            onUpdate={handleUpdateExistingOrder}
            updating={updatingOrder}
          />
        ) : (
          draftOrder && (
            <OrderCompletionModal
              order={draftOrder}
              onClose={() => setDraftOrder(null)}
              onPrintAndComplete={handlePrintAndComplete}
              onSubmitPending={handleSubmitPending}
            />
          )
        )}

        {/* Render our new Add-on Selection Modal safely */}
        <AddonSelectionModal
          isOpen={!!addonTargetId}
          catalog={catalog}
          onClose={() => setAddonTargetId(null)}
          onSelect={handleAddAddon}
        />

        <PendingOrdersDrawer
          isOpen={pendingDrawerOpen}
          onClose={() => setPendingDrawerOpen(false)}
          orders={pendingOrders}
          canMutate={canMutate}
          onResume={handleResumeOrder}
          onPayNow={(tx) => {
            setPendingDrawerOpen(false);
            setPayingPendingTx(tx);
          }}
          onDelete={requestDeletePending}
        />

        {payingPendingTx && (
          <PendingPaymentModal
            tx={payingPendingTx}
            onClose={() => setPayingPendingTx(null)}
            onComplete={handleCompletePendingPayment}
          />
        )}

        <ManagerPasswordModal
          isOpen={showPendingDeleteAuth}
          onClose={() => {
            setShowPendingDeleteAuth(false);
            setDeleteCandidate(null);
          }}
          onConfirm={() => {
            setShowPendingDeleteAuth(false);
            void confirmDeletePending();
          }}
          title="Delete Pending Order"
          requiredRole="owner"
        />
      </div>
    </div>
  );
}
