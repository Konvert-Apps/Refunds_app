import { useEffect, useState } from 'react';
import { Banner, BlockStack, Button, Divider, InlineGrid, InlineStack, Text, TextField } from '@shopify/polaris';
import api from '../apiClient';
import { apiErrorMessage } from '../types/draftOrders';
import { dateTimeLabel, statusLabel } from './timelineUtils';

interface Purchase {
  id: string;
  name: string;
  createdAt: string;
  cancelledAt: string | null;
  displayFinancialStatus: string;
  fulfillments: { deliveredAt: string | null }[];
  lineItems: { nodes: { name: string; quantity: number; sku: string | null }[] };
}

interface Credit {
  id: string;
  order: string;
  type: string;
  reason: string;
  at: string;
  expires: string;
  change: string;
  balance: string;
}

interface Page {
  orders?: Purchase[];
  entries?: Credit[];
  allOrders?: boolean | null;
  truncatedItems?: boolean;
  next: string | null;
}

export function CustomerHistory({ orderId, ledger = false }: { orderId: number; ledger?: boolean }) {
  const [filters, setFilters] = useState({ from: '', to: '', product: '' });
  const [query, setQuery] = useState(filters);
  const [cursor, setCursor] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    const path = ledger ? 'cashback' : 'history';
    api.get<Page>('/orders/' + orderId + '/' + path, {
      params: { ...(ledger ? {} : query), cursor }, signal: request.signal,
    }).then(({ data }) => {
      if (request.signal.aborted) return;
      setPage(previous => !cursor || !previous ? data : {
        ...data,
        truncatedItems: data.truncatedItems || previous.truncatedItems,
        orders: [...(previous.orders || []), ...(data.orders || [])],
        entries: [...(previous.entries || []), ...(data.entries || [])],
      });
    }).catch(err => {
      if (!request.signal.aborted) setError(apiErrorMessage(err, 'Unable to load customer history.'));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [orderId, ledger, query, cursor]);

  return (
    <BlockStack gap="300">
      {ledger ? (
        <>
          <Text as="h3" variant="headingMd">Cashback ledger</Text>
          <Text as="p" tone="subdued">Recorded rewards events linked to this customer’s orders in this shop. Older or unmatched events may be missing.</Text>
        </>
      ) : (
        <form onSubmit={event => {
          event.preventDefault();
          setPage(null);
          setCursor(null);
          setQuery({ ...filters });
        }}>
          <BlockStack gap="200">
            <InlineGrid columns={{ xs: 1, sm: 3 }} gap="200">
              <TextField label="From" type="date" value={filters.from} max={filters.to || undefined} onChange={from => setFilters({ ...filters, from })} autoComplete="off" />
              <TextField label="To" type="date" value={filters.to} min={filters.from || undefined} onChange={to => setFilters({ ...filters, to })} autoComplete="off" />
              <TextField label="Product or SKU" value={filters.product} onChange={product => setFilters({ ...filters, product })} autoComplete="off" />
            </InlineGrid>
            <InlineStack><Button submit disabled={loading}>Apply filters</Button></InlineStack>
          </BlockStack>
        </form>
      )}
      {error && <Banner tone="critical">{error}</Banner>}
      {!ledger && page && page.allOrders !== true && (
        <Banner tone="info">Shopify may limit history to 60 days. Older purchases require access to all orders.</Banner>
      )}
      {page?.truncatedItems && <Text as="p" tone="subdued">Only the first 100 items per order are shown and searched.</Text>}
      {page?.orders?.map(order => (
        <BlockStack key={order.id} gap="100">
          <Divider />
          <InlineStack align="space-between">
            <Text as="h4" fontWeight="semibold">{order.name}</Text>
            <Text as="span" tone="subdued">{order.cancelledAt ? 'Cancelled' : statusLabel(order.displayFinancialStatus)}</Text>
          </InlineStack>
          <Text as="p">Purchased {dateTimeLabel(order.createdAt)}</Text>
          {order.fulfillments.filter(item => item.deliveredAt).map((item, index) => (
            <Text key={index} as="p" tone="subdued">Delivered {dateTimeLabel(item.deliveredAt)}</Text>
          ))}
          {order.lineItems.nodes.map((item, index) => (
            <Text key={index} as="p">{item.quantity} × {item.name}{item.sku && ' · ' + item.sku}</Text>
          ))}
        </BlockStack>
      ))}
      {page?.entries?.map(entry => (
        <BlockStack key={entry.id} gap="100">
          <Divider />
          <InlineStack align="space-between">
            <Text as="h4" fontWeight="semibold">{entry.type} · {entry.order}</Text>
            <Text as="span" fontWeight="semibold">{entry.change} points</Text>
          </InlineStack>
          <Text as="p">{entry.reason} · {dateTimeLabel(entry.at)}</Text>
          <Text as="p" tone="subdued">Balance {entry.balance} points · Expiry {dateTimeLabel(entry.expires)}</Text>
        </BlockStack>
      ))}
      {page && !loading && !error && !page.orders?.length && !page.entries?.length && (
        <Text as="p" tone="subdued">{page.next ? 'No matches on this page. Load more to continue searching.' : ledger ? 'No verified rewards events found.' : 'No matching purchases found.'}</Text>
      )}
      {loading && <Text as="p" tone="subdued">Loading…</Text>}
      {page?.next && <InlineStack><Button loading={loading} onClick={() => setCursor(page.next)}>Load more</Button></InlineStack>}
    </BlockStack>
  );
}
