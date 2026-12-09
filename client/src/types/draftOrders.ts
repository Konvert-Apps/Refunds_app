import type { Money } from '../components/timelineUtils';

// Mirrors services/draftOrderService.js normalizers.
export interface DraftCustomer {
  id: string; // Customer GID
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface DraftLineItem {
  id: string;
  variantId: string | null;
  productId: string | null;
  title: string | null;
  name: string | null;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  custom: boolean;
  taxable: boolean;
  requiresShipping: boolean;
  unitPrice: Money | null;
  total: Money | null;
  image: { url: string; altText: string | null } | null;
}

export interface DraftSummary {
  id: number;
  gid: string;
  name: string | null;
  status: 'OPEN' | 'INVOICE_SENT' | 'COMPLETED' | string | null;
  createdAt: string | null;
  updatedAt: string | null;
  email: string | null;
  tags: string[];
  total: Money | null;
  customer: DraftCustomer | null;
  order: { id: number; name: string | null } | null;
}

export interface DraftDetail extends DraftSummary {
  note: string;
  phone: string | null;
  currencyCode: string | null;
  taxesIncluded: boolean;
  invoiceUrl: string | null;
  invoiceSentAt: string | null;
  totals: {
    subtotal: Money | null;
    tax: Money | null;
    shipping: Money | null;
    total: Money | null;
  };
  lineItems: DraftLineItem[];
}

export interface Calculated {
  currencyCode: string | null;
  taxesIncluded: boolean;
  subtotal: Money | null;
  tax: Money | null;
  shipping: Money | null;
  total: Money | null;
}

export interface ProductVariant {
  id: string;
  title: string | null;
  sku: string | null;
  price: string | null;
  inventoryQuantity: number | null;
  image: { url: string; altText: string | null } | null;
}

export interface ProductResult {
  id: string;
  title: string | null;
  status: string | null;
  image: { url: string; altText: string | null } | null;
  variants: ProductVariant[];
}

/** One row of the editor's cart. `key` is client-only. */
export interface EditorLine {
  key: string;
  variantId: string | null; // null = custom item
  title: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  price: string; // unit price; editable only for custom items
  quantity: number;
  taxable: boolean;
  requiresShipping: boolean;
}

export const apiErrorMessage = (err: unknown, fallback: string): string =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
