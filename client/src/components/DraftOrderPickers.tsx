import { useEffect, useRef, useState } from 'react';
import {
  Modal,
  TextField,
  BlockStack,
  InlineStack,
  Text,
  Checkbox,
  Thumbnail,
  Banner,
  Box,
  Button,
  SkeletonBodyText,
  Divider,
} from '@shopify/polaris';
import { ImageIcon, SearchIcon } from '@shopify/polaris-icons';
import api from '../apiClient';
import { apiErrorMessage } from '../types/draftOrders';
import type { DraftCustomer, ProductResult, ProductVariant } from '../types/draftOrders';

/** Runs `fn` after the user stops typing, ignoring stale responses. */
function useDebouncedSearch<T>(
  open: boolean,
  term: string,
  fetcher: (q: string) => Promise<T>,
  delayMs = 350
) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const mine = ++seq.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await fetcher(term.trim());
        if (mine !== seq.current) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (mine !== seq.current) return;
        setData(null);
        setError(apiErrorMessage(err, 'Search failed.'));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, delayMs);
    return () => clearTimeout(timer);
    // `fetcher` is stable for the lifetime of each picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, term, delayMs]);

  return { data, loading, error };
}

export interface PickedVariant {
  product: ProductResult;
  variant: ProductVariant;
}

const fetchProducts = async (q: string) =>
  (await api.get<{ products: ProductResult[] }>('/draft-orders/lookup/products', { params: { q, limit: 20 } }))
    .data.products;

export function ProductPickerModal({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (picked: PickedVariant[]) => void;
}) {
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState<Record<string, PickedVariant>>({});
  const { data, loading, error } = useDebouncedSearch(open, term, fetchProducts);

  useEffect(() => {
    if (open) {
      setTerm('');
      setSelected({});
    }
  }, [open]);

  const toggle = (picked: PickedVariant, on: boolean) =>
    setSelected((prev) => {
      const next = { ...prev };
      if (on) next[picked.variant.id] = picked;
      else delete next[picked.variant.id];
      return next;
    });

  const count = Object.keys(selected).length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Select products"
      primaryAction={{
        content: count ? `Add ${count} variant${count === 1 ? '' : 's'}` : 'Add',
        disabled: count === 0,
        onAction: () => onAdd(Object.values(selected)),
      }}
      secondaryActions={[{ content: 'Cancel', onAction: onClose }]}
    >
      <Modal.Section>
        <BlockStack gap="300">
          <TextField
            label="Search products"
            labelHidden
            autoComplete="off"
            prefix={<SearchIcon width={16} />}
            placeholder="Search products"
            value={term}
            onChange={setTerm}
            autoFocus
          />
          {error && <Banner tone="critical">{error}</Banner>}
          <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
            {loading && !data && <SkeletonBodyText lines={6} />}
            {data && data.length === 0 && !loading && (
              <Text as="p" tone="subdued">No products found.</Text>
            )}
            <BlockStack gap="200">
              {(data || []).map((product) => (
                <BlockStack key={product.id} gap="100">
                  <InlineStack gap="300" blockAlign="center" wrap={false}>
                    <Thumbnail size="small" source={product.image?.url || ImageIcon} alt={product.title || 'Product'} />
                    <Text as="span" fontWeight="semibold">{product.title}</Text>
                    {product.status && product.status !== 'ACTIVE' && (
                      <Text as="span" tone="subdued" variant="bodySm">{product.status.toLowerCase()}</Text>
                    )}
                  </InlineStack>
                  <Box paddingInlineStart="1000">
                    <BlockStack gap="100">
                      {product.variants.map((variant) => (
                        <InlineStack key={variant.id} align="space-between" blockAlign="center" wrap={false}>
                          <Checkbox
                            label={variant.title && variant.title !== 'Default Title' ? variant.title : 'Default variant'}
                            checked={!!selected[variant.id]}
                            onChange={(on) => toggle({ product, variant }, on)}
                          />
                          <InlineStack gap="400">
                            {variant.inventoryQuantity != null && (
                              <Text as="span" tone="subdued" variant="bodySm">{variant.inventoryQuantity} available</Text>
                            )}
                            <Text as="span">{variant.price != null ? `₹${variant.price}` : '—'}</Text>
                          </InlineStack>
                        </InlineStack>
                      ))}
                    </BlockStack>
                  </Box>
                  <Divider />
                </BlockStack>
              ))}
            </BlockStack>
          </div>
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}

export interface CustomItemValues {
  title: string;
  price: string;
  quantity: number;
  taxable: boolean;
}

export function CustomItemModal({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (item: CustomItemValues) => void;
}) {
  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [taxable, setTaxable] = useState(true);

  useEffect(() => {
    if (open) {
      setTitle('');
      setPrice('');
      setQuantity('1');
      setTaxable(true);
    }
  }, [open]);

  const priceOk = /^\d+(\.\d{1,2})?$/.test(price.trim());
  const qty = Number(quantity);
  const qtyOk = Number.isInteger(qty) && qty >= 1;
  const valid = title.trim().length > 0 && priceOk && qtyOk;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add custom item"
      primaryAction={{
        content: 'Add item',
        disabled: !valid,
        onAction: () => onAdd({ title: title.trim(), price: price.trim(), quantity: qty, taxable }),
      }}
      secondaryActions={[{ content: 'Cancel', onAction: onClose }]}
    >
      <Modal.Section>
        <BlockStack gap="300">
          <TextField label="Item name" autoComplete="off" value={title} onChange={setTitle} autoFocus />
          <InlineStack gap="300" wrap={false}>
            <div style={{ flex: 1 }}>
              <TextField
                label="Price"
                autoComplete="off"
                prefix="₹"
                value={price}
                onChange={setPrice}
                error={price && !priceOk ? 'Enter a number like 499 or 499.50' : undefined}
              />
            </div>
            <div style={{ flex: 1 }}>
              <TextField
                label="Quantity"
                type="number"
                min={1}
                autoComplete="off"
                value={quantity}
                onChange={setQuantity}
                error={!qtyOk ? 'Whole number, at least 1' : undefined}
              />
            </div>
          </InlineStack>
          <Checkbox label="Charge tax on this item" checked={taxable} onChange={setTaxable} />
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}

const fetchCustomers = async (q: string) =>
  (await api.get<{ customers: DraftCustomer[] }>('/draft-orders/lookup/customers', { params: { q, limit: 10 } }))
    .data.customers;

export function CustomerPickerModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (customer: DraftCustomer) => void;
}) {
  const [term, setTerm] = useState('');
  const { data, loading, error } = useDebouncedSearch(open, term, fetchCustomers);

  useEffect(() => {
    if (open) setTerm('');
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Select customer"
      secondaryActions={[{ content: 'Cancel', onAction: onClose }]}
    >
      <Modal.Section>
        <BlockStack gap="300">
          <TextField
            label="Search customers"
            labelHidden
            autoComplete="off"
            prefix={<SearchIcon width={16} />}
            placeholder="Search by name, email or phone"
            value={term}
            onChange={setTerm}
            autoFocus
          />
          {error && <Banner tone="critical">{error}</Banner>}
          {loading && !data && <SkeletonBodyText lines={4} />}
          {data && data.length === 0 && !loading && <Text as="p" tone="subdued">No customers found.</Text>}
          <BlockStack gap="100">
            {(data || []).map((customer) => (
              <Button key={customer.id} variant="tertiary" textAlign="left" fullWidth onClick={() => onPick(customer)}>
                {[customer.name, customer.email || customer.phone].filter(Boolean).join(' · ') || customer.id}
              </Button>
            ))}
          </BlockStack>
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}
