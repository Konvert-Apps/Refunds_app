import { useEffect, useState } from 'react';
import { Badge, Banner, BlockStack, Button, Divider, InlineGrid, InlineStack, Text, TextField } from '@shopify/polaris';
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

interface Page {
  orders?: Purchase[];
  allOrders?: boolean | null;
  truncatedItems?: boolean;
  next: string | null;
}

interface CashbackEntry {
  id: string;
  at: string | null;
  direction: 'credit' | 'debit';
  source: string;
  points: number;
  label: string;
  staff: string | null;
  state: string;
  pending: number;
}

interface Cashback {
  enrolled: boolean;
  customer: { since: string | null } | null;
  summary: {
    available: number | null;
    pending: number | null;
    held: number | null;
    spendable: number | null;
    expiringSoon: number | null;
    lifetimeEarned: number | null;
    lifetimeRedeemed: number | null;
  } | null;
  entries: CashbackEntry[];
}

const points = (value: number) => value.toLocaleString('en-IN');

const summaryItems: [keyof NonNullable<Cashback['summary']>, string][] = [
  ['available', 'Available points'],
  ['pending', 'Pending points'],
  ['held', 'Held'],
  ['spendable', 'Spendable'],
  ['expiringSoon', 'Expiring soon'],
  ['lifetimeEarned', 'Lifetime earned'],
  ['lifetimeRedeemed', 'Lifetime redeemed'],
];

function CashbackLedger({ orderId }: { orderId: number }) {
  const [data, setData] = useState<Cashback | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    api.get<Cashback>('/orders/' + orderId + '/cashback', { signal: request.signal }).then(({ data }) => {
      if (!request.signal.aborted) setData(data);
    }).catch(err => {
      if (!request.signal.aborted) setError(apiErrorMessage(err, 'Unable to load the cashback ledger.'));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [orderId]);

  const summary = data?.summary;
  return (
    <BlockStack gap="300">
      <Text as="h3" variant="headingMd">Cashback ledger</Text>
      {error && <Banner tone="critical">{error}</Banner>}
      {loading && <Text as="p" tone="subdued">Loading…</Text>}
      {data && !data.enrolled && !loading && (
        <Text as="p" tone="subdued">This customer has no cashback account.</Text>
      )}
      {data?.enrolled && summary && (
        <>
          {data.customer?.since && <Text as="p" tone="subdued">Customer since {dateTimeLabel(data.customer.since)}</Text>}
          <InlineGrid columns={{ xs: 2, sm: 4 }} gap="300">
            {summaryItems.filter(([key]) => summary[key] !== null && summary[key] !== undefined).map(([key, label]) => (
              <BlockStack key={key} gap="050">
                <Text as="span" tone="subdued" variant="bodySm">{label}</Text>
                <Text as="span" fontWeight="semibold">{points(summary[key] as number)}</Text>
              </BlockStack>
            ))}
          </InlineGrid>
          {!data.entries.length && <Text as="p" tone="subdued">No cashback activity yet.</Text>}
          {data.entries.map(entry => (
            <BlockStack key={entry.id} gap="100">
              <Divider />
              <InlineStack align="space-between" blockAlign="center">
                <Text as="h4" fontWeight="semibold">{entry.label || statusLabel(entry.source)}</Text>
                <Text as="span" fontWeight="semibold" tone={entry.direction === 'debit' ? 'critical' : 'success'}>
                  {entry.direction === 'debit' ? '−' : '+'}{points(entry.points)} points
                </Text>
              </InlineStack>
              <InlineStack gap="200" blockAlign="center">
                <Text as="span" tone="subdued">{entry.at ? dateTimeLabel(entry.at) : '—'}</Text>
                {entry.source && <Text as="span" tone="subdued">{statusLabel(entry.source)}</Text>}
                {entry.state && <Badge tone={entry.state === 'available' ? 'success' : 'attention'}>{statusLabel(entry.state)}</Badge>}
                {entry.pending > 0 && <Text as="span" tone="subdued">{points(entry.pending)} pending</Text>}
                {entry.staff && <Text as="span" tone="subdued">by {entry.staff}</Text>}
              </InlineStack>
            </BlockStack>
          ))}
        </>
      )}
    </BlockStack>
  );
}

function PurchaseHistory({ orderId }: { orderId: number }) {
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
    api.get<Page>('/orders/' + orderId + '/history', {
      params: { ...query, cursor }, signal: request.signal,
    }).then(({ data }) => {
      if (request.signal.aborted) return;
      setPage(previous => !cursor || !previous ? data : {
        ...data,
        truncatedItems: data.truncatedItems || previous.truncatedItems,
        orders: [...(previous.orders || []), ...(data.orders || [])],
      });
    }).catch(err => {
      if (!request.signal.aborted) setError(apiErrorMessage(err, 'Unable to load customer history.'));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [orderId, query, cursor]);

  return (
    <BlockStack gap="300">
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
      {error && <Banner tone="critical">{error}</Banner>}
      {page && page.allOrders !== true && (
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
      {page && !loading && !error && !page.orders?.length && (
        <Text as="p" tone="subdued">{page.next ? 'No matches on this page. Load more to continue searching.' : 'No matching purchases found.'}</Text>
      )}
      {loading && <Text as="p" tone="subdued">Loading…</Text>}
      {page?.next && <InlineStack><Button loading={loading} onClick={() => setCursor(page.next)}>Load more</Button></InlineStack>}
    </BlockStack>
  );
}

export function CustomerHistory({ orderId, ledger = false }: { orderId: number; ledger?: boolean }) {
  return ledger ? <CashbackLedger orderId={orderId} /> : <PurchaseHistory orderId={orderId} />;
}
