import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banner, BlockStack, Button, Checkbox, ChoiceList, Divider, InlineGrid, InlineStack, Select, Text, TextField } from '@shopify/polaris';
import { toast } from 'sonner';
import api from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { apiErrorMessage } from '../types/draftOrders';
import { CustomerHistory } from './CustomerHistory';
import { dateTimeLabel, money, statusLabel } from './timelineUtils';

const fields = {
  firstName: 'First name', lastName: 'Last name', phone: 'Phone', company: 'Company',
  address1: 'Street address', address2: 'Apartment or unit', city: 'City', provinceCode: 'State code',
  zip: 'Postal code', countryCode: 'Country code (two letters)',
};
type Address = Record<keyof typeof fields, string>;
interface Shipment {
  status: string;
  displayStatus: string | null;
  deliveredAt: string | null;
  estimatedDeliveryAt: string | null;
  trackingInfo: { company: string; number: string; url: string }[];
}
interface Order {
  name: string;
  updatedAt: string;
  note: string | null;
  canCancel: boolean;
  cancelledAt: string | null;
  currency: string;
  refundable: number;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  shippingAddress: Address | null;
  customer: { id: string; displayName: string } | null;
  fulfillments: Shipment[];
}
interface Support {
  order: Order;
  operation: {
    status: 'submitting' | 'processing' | 'completed' | 'review';
    refund: boolean;
    amount?: number;
    currency?: string;
    partial?: boolean;
    phase?: 'refunding' | 'cancelling' | null;
  } | null;
}
const reasons = [
  { label: 'Select a reason', value: '' },
  { label: 'Customer request', value: 'CUSTOMER' },
  { label: 'Payment declined', value: 'DECLINED' },
  { label: 'Inventory unavailable', value: 'INVENTORY' },
  { label: 'Fraud', value: 'FRAUD' },
  { label: 'Staff error', value: 'STAFF' },
  { label: 'Other', value: 'OTHER' },
];

function Delivery({ order }: { order: Order }) {
  const shipments = order.fulfillments.map((shipment, index) => {
    const tracking = shipment.trackingInfo.map(item => [item.company, item.number, item.url].filter(Boolean).join(' · '));
    return [
      'Shipment ' + (index + 1) + ' · ' + statusLabel(shipment.displayStatus || shipment.status),
      ...tracking,
      shipment.deliveredAt ? 'Delivered ' + dateTimeLabel(shipment.deliveredAt)
        : shipment.estimatedDeliveryAt ? 'Estimated delivery ' + dateTimeLabel(shipment.estimatedDeliveryAt) : '',
    ].filter(Boolean).join('\n');
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText([order.name, ...shipments].join('\n\n'));
      toast.success('Delivery details copied.');
    } catch {
      toast.error('Select the delivery text and copy it manually.');
    }
  }
  return (
    <BlockStack gap="200">
      <InlineStack align="space-between" blockAlign="center">
        <Text as="h3" variant="headingMd">Delivery</Text>
        {shipments.length > 0 && <Button size="slim" onClick={copy}>Copy delivery details</Button>}
      </InlineStack>
      {shipments.length ? shipments.map((text, index) => (
        <div key={index} style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{text}</div>
      )) : <Text as="p" tone="subdued">No shipments yet.</Text>}
    </BlockStack>
  );
}

function EditDetails({ order, save, busy, noteOnly = false }: { order: Order; save: (body: object) => void; busy: boolean; noteOnly?: boolean }) {
  // Roles without `refund` may change the note only, so the address is never loaded into the form.
  const [address, setAddress] = useState(noteOnly ? null : order.shippingAddress);
  const [note, setNote] = useState(order.note || '');
  const [reviewing, setReviewing] = useState(false);
  const changed = address ? (Object.keys(fields) as (keyof Address)[]).filter(key =>
    (address[key] || '') !== (order.shippingAddress?.[key] || '')) : [];
  const noteChanged = note !== (order.note || '');
  if (reviewing) {
    return (
      <BlockStack gap="300">
        <Text as="h3" variant="headingMd">Review changes to {order.name}</Text>
        {changed.map(key => (
          <Text as="p" key={key}>{fields[key]} · {order.shippingAddress?.[key] || 'Empty'} → {address?.[key] || 'Empty'}</Text>
        ))}
        {noteChanged && <Text as="p">Order note · {note || 'Remove note'}</Text>}
        <InlineStack gap="200">
          <Button disabled={busy} onClick={() => setReviewing(false)}>Back</Button>
          <Button variant="primary" loading={busy} onClick={() => save({
            updatedAt: order.updatedAt, ...(noteChanged && { note }), ...(changed.length && { shippingAddress: address }),
          })}>Save changes</Button>
        </InlineStack>
      </BlockStack>
    );
  }
  const fulfilled = order.displayFulfillmentStatus !== 'UNFULFILLED';
  const group = (title: string, keys: (keyof Address)[]) => address && (
    <BlockStack gap="200">
      <Text as="h4" variant="headingSm">{title}</Text>
      <InlineGrid columns={{ xs: 1, sm: 2 }} gap="200">
        {keys.map(key => (
          <TextField key={key} label={fields[key]} value={address[key] || ''} autoComplete="off"
            onChange={value => setAddress({ ...address, [key]: key === 'countryCode' ? value.toUpperCase() : value })} />
        ))}
      </InlineGrid>
    </BlockStack>
  );
  return (
    <BlockStack gap="300">
      <Text as="h3" variant="headingMd">Edit order details</Text>
      {address && fulfilled && (
        <Banner tone="warning">
          This order is already {statusLabel(order.displayFulfillmentStatus).toLowerCase()}. Changing the recipient or address
          updates the order record in Shopify only; it does not redirect a parcel that has shipped.
        </Banner>
      )}
      {group('Recipient', ['firstName', 'lastName', 'phone'])}
      {group('Address', ['company', 'address1', 'address2', 'city', 'provinceCode', 'zip', 'countryCode'])}
      <TextField label="Order note" value={note} onChange={setNote} multiline={3} autoComplete="off" />
      <InlineStack><Button variant="primary" disabled={!changed.length && !noteChanged} onClick={() => setReviewing(true)}>Review changes</Button></InlineStack>
    </BlockStack>
  );
}

// A refund amount is valid when it is above zero, within what is refundable, and has at most two decimals.
function parseRefundAmount(text: string, refundable: number): number | null {
  if (!/^\d+(\.\d{1,2})?$/.test(text.trim())) return null;
  const value = Number(text);
  return value > 0 && value <= refundable ? value : null;
}

function CancelOrder({ order, refund, busy, submit }: { order: Order; refund: boolean; busy: boolean; submit: (body: object) => void }) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const [restock, setRestock] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [mode, setMode] = useState<'full' | 'partial'>('full');
  const [partialText, setPartialText] = useState('');
  const format = (value: number) => money({ amount: String(value), currencyCode: order.currency });
  const partialValue = parseRefundAmount(partialText, order.refundable);
  // Refunding the whole refundable balance is the same as a full refund.
  const amountValue = !refund ? order.refundable : mode === 'full' ? order.refundable : partialValue;
  const isPartial = refund && amountValue !== null && amountValue < order.refundable;
  const amount = amountValue === null ? '' : format(amountValue);
  const title = refund ? 'Cancel and refund' : 'Cancel order';
  return (
    <BlockStack gap="300">
      <Text as="h3" variant="headingMd">{title} · {order.name}</Text>
      <Text as="p">{statusLabel(order.displayFinancialStatus)} · {statusLabel(order.displayFulfillmentStatus)}</Text>
      {refund && (
        <BlockStack gap="200">
          <ChoiceList title="Refund amount" selected={[mode]} disabled={busy}
            onChange={([value]) => { setMode(value as 'full' | 'partial'); setConfirmed(false); }}
            choices={[
              { label: 'Full refund · ' + format(order.refundable), value: 'full' },
              { label: 'Partial refund', value: 'partial' },
            ]} />
          {mode === 'partial' && (
            <TextField label="Amount to refund" type="number" value={partialText} autoComplete="off" disabled={busy}
              prefix={order.currency} min={0.01} max={order.refundable} step={0.01}
              onChange={value => { setPartialText(value); setConfirmed(false); }}
              helpText={'Up to ' + format(order.refundable) + '. The order is cancelled after this amount is refunded.'}
              error={partialText && partialValue === null ? 'Enter an amount above 0, up to ' + format(order.refundable) + ', with at most two decimals.' : undefined} />
          )}
        </BlockStack>
      )}
      <Banner tone="warning">
        {refund ? (isPartial ? 'Refund ' + amount + ' to the original payment method, then cancel the order. '
          + format(order.refundable - (amountValue ?? 0)) + ' is not refunded. Refund rules apply.'
          : 'Refund ' + amount + ' to the original payment method. Refund rules apply.')
          : order.refundable > 0 ? 'The customer will receive no refund. ' + format(order.refundable) + ' will remain refundable.'
            : 'No payment will be refunded. Shopify voids any outstanding authorization.'}
      </Banner>
      <Select label="Cancellation reason" options={reasons} value={reason} onChange={setReason} disabled={busy} />
      <TextField label="Staff note" value={note} onChange={setNote} autoComplete="off" maxLength={500} disabled={busy} />
      <Checkbox label="Restock items" checked={restock} onChange={setRestock} disabled={busy} />
      <Checkbox label="Notify customer" checked={notify} onChange={setNotify} disabled={busy} />
      <Checkbox label={'I confirm cancellation of ' + order.name + (refund ? ' and a ' + (isPartial ? 'partial ' : '') + 'refund of ' + amount : ' without a refund')}
        checked={confirmed} onChange={setConfirmed} disabled={busy || amountValue === null} />
      <InlineStack>
        <Button variant="primary" tone="critical" loading={busy} disabled={!confirmed || !reason || amountValue === null}
          onClick={() => submit({ refund, reason, note, notify, restock, amount: amountValue, updatedAt: order.updatedAt })}>
          {title}
        </Button>
      </InlineStack>
    </BlockStack>
  );
}

export function OrderSupport({ orderId, onLocked }: { orderId: number; onLocked: (id: number) => void }) {
  const { can, specificTenantId } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<Support | null>(null);
  const [view, setView] = useState<'main' | 'edit' | 'cancel' | 'refund' | 'history' | 'ledger'>('main');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const base = '/orders/' + orderId;
  const processing = data?.operation?.status === 'processing';
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    api.get<Support>(base + '/support', { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setData(data);
      setError('');
      if (data.operation?.status === 'processing') timer = setTimeout(() => setRevision(value => value + 1), 3000);
    }).catch(err => {
      if (!controller.signal.aborted) setError(apiErrorMessage(err, 'Unable to load order actions.'));
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, revision]);

  useEffect(() => {
    if (data?.operation && (data.operation.status !== 'completed' || data.operation.refund)) onLocked(orderId);
  }, [data, onLocked, orderId]);

  async function act(body?: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (view === 'edit') {
        await api.patch(base, body);
        toast.success('Order updated.');
      } else if (view === 'cancel' || view === 'refund') {
        const result = await api.post(base + '/cancel', body);
        if (result.data.pendingId) setNotice('Approval requested. Reference ' + result.data.pendingId);
        else setData(current => current && { ...current, operation: result.data.operation });
      } else {
        const result = await api.get(base + '/duplicate');
        navigate('/draft-orders/new', { state: { tenantId: specificTenantId, duplicate: result.data } });
        return;
      }
      setView('main');
      setRevision(value => value + 1);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not complete this action.'));
    } finally {
      setBusy(false);
    }
  }

  async function retryCancel() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.post(base + '/cancel/retry');
      setData(current => current && { ...current, operation: result.data.operation });
      setRevision(value => value + 1);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not retry the cancellation.'));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <Banner tone="critical">{error}</Banner> : <Text as="p" tone="subdued">Loading delivery and actions…</Text>;
  const { order, operation } = data;
  const locked = !!operation || !!order.cancelledAt || !!notice;
  // A partial refund went through but the cancel step did not: only the cancellation is left to retry.
  const refundedNotCancelled = operation?.status === 'review' && operation.partial && operation.phase === 'cancelling';
  return (
    <BlockStack gap="300">
      {error && <Banner tone="critical">{error}</Banner>}
      {notice && <Banner tone="info">{notice}</Banner>}
      {operation && (
        <Banner tone={operation.status === 'completed' ? 'success' : operation.status === 'review' ? 'critical' : 'info'}>
          {operation.status === 'completed' ? (operation.refund ? (operation.partial ? 'Order cancelled and partially refunded.' : 'Order cancelled and refunded.') : 'Order cancelled.')
            : refundedNotCancelled ? 'The refund' + (operation.amount != null ? ' of ' + money({ amount: String(operation.amount), currencyCode: operation.currency || order.currency }) : '')
              + ' was issued, but the order has not been cancelled yet.'
              : operation.status === 'review' ? 'Check cancellation and payment status in Shopify before taking further action.'
                : operation.partial && operation.phase === 'refunding' ? 'Shopify is processing the partial refund.'
                  : 'Shopify is processing the cancellation.'}
        </Banner>
      )}
      {view !== 'main' && <InlineStack><Button disabled={busy} onClick={() => { setView('main'); setError(''); }}>Back to order</Button></InlineStack>}
      {view === 'main' && (
        <>
          <InlineStack gap="200">
            {order.customer && <Button onClick={() => setView('history')}>Customer history</Button>}
            {order.customer && <Button onClick={() => setView('ledger')}>Cashback ledger</Button>}
            {can('draftOrders') && <Button loading={busy} onClick={() => act()}>Duplicate order</Button>}
            {can('editOrderNote') && !locked && <Button onClick={() => setView('edit')}>{can('refund') ? 'Edit details' : 'Edit note'}</Button>}
            {(can('refund') || can('cancelOrder')) && (can('cancelOrder') || order.refundable === 0) && order.canCancel && !locked && (
              <Button tone="critical" onClick={() => setView('cancel')}>Cancel order</Button>
            )}
            {can('refund') && order.canCancel && !locked && order.refundable > 0 && (
              <Button tone="critical" onClick={() => setView('refund')}>Cancel and refund</Button>
            )}
            {refundedNotCancelled && can('refund') && <Button tone="critical" loading={busy} onClick={retryCancel}>Retry cancellation</Button>}
            {processing && error && <Button onClick={() => setRevision(value => value + 1)}>Refresh status</Button>}
          </InlineStack>
          <Divider />
          <Delivery order={order} />
          {order.shippingAddress && (
            <Text as="p" tone="subdued">{Object.keys(fields).map(key => order.shippingAddress?.[key as keyof Address]).filter(Boolean).join(' · ')}</Text>
          )}
          {order.note && <Text as="p">Order note · {order.note}</Text>}
        </>
      )}
      {view === 'edit' && <EditDetails order={order} busy={busy} save={act} noteOnly={!can('refund')} />}
      {(view === 'cancel' || view === 'refund') && <CancelOrder order={order} refund={view === 'refund'} busy={busy} submit={act} />}
      {(view === 'history' || view === 'ledger') && <CustomerHistory orderId={orderId} ledger={view === 'ledger'} />}
      <Divider />
    </BlockStack>
  );
}
