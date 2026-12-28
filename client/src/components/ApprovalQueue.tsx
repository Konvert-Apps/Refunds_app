import { useEffect, useState } from 'react';
import { Banner, BlockStack, Button, Divider, InlineStack, Text } from '@shopify/polaris';
import api from '../apiClient';
import { apiErrorMessage } from '../types/draftOrders';
import { ConfirmDialog } from './ConfirmDialog';
import { dateTimeLabel, money } from './timelineUtils';

interface Pending {
  _id: string;
  createdAt: string;
  status: string;
  requester?: { name: string };
  ruleDecision: { reason: string };
  payload: {
    orderId: string;
    amount: number;
    note?: string;
    lineItems?: { lineItemId: number; amount: number }[];
    cancellation?: { reason: string; restock: boolean; notify: boolean; currency?: string };
  };
  context?: { order?: { name: string; currency?: string }; request?: { lineItems: { lineItemId: number; amount: number }[] } };
}

function summary(request: Pending) {
  const { amount, cancellation, orderId } = request.payload;
  const items = request.payload.lineItems || request.context?.request?.lineItems || [];
  const action = cancellation ? 'Cancel and refund' : items.length ? 'Partial refund' : 'Full refund';
  const formatted = money({ amount: String(amount), currencyCode: cancellation?.currency || request.context?.order?.currency || null });
  return [request.context?.order?.name || orderId, action, formatted].join(' · ');
}

export function ApprovalQueue({ onApproved }: { onApproved: (orderId: string) => void }) {
  const [requests, setRequests] = useState<Pending[]>([]);
  const [decision, setDecision] = useState<{ request: Pending; action: 'approve' | 'deny' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.get('/refund/pending', { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setRequests(data.pending || []);
    }).catch(err => {
      if (!controller.signal.aborted) setError(apiErrorMessage(err, 'Unable to load approvals.'));
    });
    return () => controller.abort();
  }, [version]);

  async function resolve() {
    if (!decision || busy) return;
    const { request, action } = decision;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { data } = await api.post('/refund/' + request._id + '/' + action);
      if (action === 'approve') onApproved(request.payload.orderId);
      setNotice(data.operation ? 'Cancellation submitted. Open the order to check its status.'
        : action === 'approve' ? 'Refund approved and submitted.' : 'Request denied.');
    } catch (err) {
      setError(apiErrorMessage(err, 'Unable to resolve this request.'));
    } finally {
      setBusy(false);
      setDecision(null);
      setVersion(value => value + 1);
    }
  }

  return (
    <div style={{ padding: 20 }}>
      <BlockStack gap="300">
        {error && <Banner tone="critical">{error}</Banner>}
        {notice && <Banner tone="info">{notice}</Banner>}
        {!requests.length && !error && <Text as="p" tone="subdued">No requests awaiting approval.</Text>}
        {requests.map(request => {
          const { cancellation, note } = request.payload;
          const items = request.payload.lineItems || request.context?.request?.lineItems || [];
          return (
            <BlockStack key={request._id} gap="200">
              <Text as="h3" variant="headingMd">{summary(request)}</Text>
              <Text as="p">{request.requester?.name || 'Agent'} · {dateTimeLabel(request.createdAt)} · {request.ruleDecision.reason}</Text>
              {items.map(item => <Text as="p" key={item.lineItemId}>Item {item.lineItemId} · {item.amount}</Text>)}
              {cancellation && (
                <Text as="p">{cancellation.reason} · {cancellation.restock ? 'Restock items' : 'Keep inventory unchanged'} · {cancellation.notify ? 'Notify customer' : 'No notification'}</Text>
              )}
              {note && <Text as="p">{note}</Text>}
              {request.status === 'PROCESSING' ? <Banner tone="warning">Check Shopify for the outcome before retrying.</Banner> : (
                <InlineStack gap="200">
                  <Button variant="primary" onClick={() => setDecision({ request, action: 'approve' })}>Approve</Button>
                  <Button onClick={() => setDecision({ request, action: 'deny' })}>Deny</Button>
                </InlineStack>
              )}
              <Divider />
            </BlockStack>
          );
        })}
        <ConfirmDialog open={!!decision} title={decision?.action === 'approve' ? 'Approve request' : 'Deny request'}
          message={decision ? summary(decision.request) : ''} loading={busy} onConfirm={resolve}
          onCancel={() => { if (!busy) setDecision(null); }} />
      </BlockStack>
    </div>
  );
}
