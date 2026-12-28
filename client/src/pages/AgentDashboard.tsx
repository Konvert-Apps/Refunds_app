import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banner, Card, Icon, Text, TextField, InlineStack, Badge, Button, IndexTable, Modal, Box, Checkbox, BlockStack, Tooltip, UnstyledButton } from '@shopify/polaris';
import { toast } from 'sonner';
import { CustomSelect } from '../components/CustomSelect';
import { OrderTimelineModal } from '../components/OrderTimelineModal';
import { ApprovalQueue } from '../components/ApprovalQueue';
import { CustomerHistory } from '../components/CustomerHistory';
import { money } from '../components/timelineUtils';
import { CashDollarIcon, OrderIcon, SearchIcon } from '@shopify/polaris-icons';
import api from '../apiClient';
import { SELECT_TENANT_MESSAGE, useAuth } from '../auth/AuthContext';
import { PageHeading } from '../components/PageHeading';
import {
	useAgentSearch,
	type CashbackStatus,
	type CashbackSummary,
	type OrderLineItem,
	type OrderSummary,
	type PreviewResult,
} from '../agent/AgentSearchContext';

// Keep in sync with MAX_NOTE_LENGTH in controllers/refundsController.js — the
// backend trims and truncates to this, so cap input here rather than silently
// dropping characters server-side.
const NOTE_MAX_LENGTH = 500;

const searchOptions = [
  { label: 'Phone number', value: 'phone', placeholder: 'Enter a phone number' },
  { label: 'Order name', value: 'orderName', placeholder: 'Enter an order name, e.g. #1234' },
  { label: 'Email address', value: 'email', placeholder: 'Enter a customer email' },
] as const;

const emptyConfirm = {
	open: false,
	type: null,
	orderId: null,
	amountLabel: '',
	customerName: '',
	note: '',
} as const;

interface GetOrdersResponse { orders: OrderSummary[]; nextPageInfo?: string | null }

interface BulkPreviewResponse {
	results: PreviewResult[];
	cashbackSummary?: CashbackSummary | null;
	cashbackSummaries?: CashbackSummary[];
	cashbackStatus?: CashbackStatus;
}

export default function AgentDashboard() {
	// Viewers (no `refund` capability) can search and look, but not act.
	const { can, specificTenantId, isStoreLocked } = useAuth();
	const hasTenant = !!specificTenantId;
	const canRefund = can('refund');
	const {
		searchMode,
		setSearchMode,
		query,
		setQuery,
		orders,
		setOrders,
		preview,
		setPreview,
		tab,
		setTab,
		cashbackSummary,
		setCashbackSummary,
		cashbackStatus,
		setCashbackStatus,
		setLastFetchedAt,
		clearSearch,
	} = useAgentSearch();
	const [loading, setLoading] = useState(false);
	const lockRefund = useCallback((id: number | string) => {
		setOrders(previous => previous?.map(order => String(order.id) === String(id) ? { ...order, refundLocked: true } : order) || null);
	}, [setOrders]);
	const searchRequest = useRef<AbortController | null>(null);
	useEffect(() => () => searchRequest.current?.abort(), []);
	const [error, setError] = useState<string | null>(null);
	// Partial refund dialog state
	const [partialDlg, setPartialDlg] = useState<{ open: boolean; order: OrderSummary | null }>({ open: false, order: null });
	// Shopify order timeline dialog state
	const [timelineDlg, setTimelineDlg] = useState<{ open: boolean; order: OrderSummary | null }>({ open: false, order: null });
	// Selection state per orderId -> per lineItemId -> { selected, quantity, amount }
	const [selections, setSelections] = useState<Record<number, Record<number, { selected: boolean; quantity: number; amount: string }>>>({});
	// Confirmation dialog state
	const [confirm, setConfirm] = useState<{
		open: boolean;
		type: 'full' | 'partial' | null;
		orderId: number | null;
		amountLabel: string;
		customerName: string;
		note?: string;
	}>({ ...emptyConfirm });
	// Confirm action loading state
	const [confirmLoading, setConfirmLoading] = useState(false);
	// Add-comment dialog state
	const [commentDlg, setCommentDlg] = useState<{ open: boolean; orderId: number | null; text: string }>({ open: false, orderId: null, text: '' });
	const [commentLoading, setCommentLoading] = useState(false);

	const merged = useMemo(() => {
		if (!orders) return [] as Array<{ order: OrderSummary; preview?: PreviewResult }>;
		return orders.map(o => ({ order: o, preview: preview[String(o.id)] }));
	}, [orders, preview]);




	async function onSearch(e: React.FormEvent) {
		e.preventDefault();
		if (!hasTenant || !query.trim() || loading) return;
		const request = new AbortController();
		searchRequest.current = request;
		setError(null);
		setLoading(true);
		setOrders(null);
		setTab(0);
		setPreview({});
		setSelections({});
		setCashbackSummary(null);
		setCashbackStatus('idle');
		try {
			const params = searchMode === 'phone' ? { phone: query } : searchMode === 'email' ? { email: query } : { orderName: query };
			const res = await api.get<GetOrdersResponse>('/orders', { params, signal: request.signal });
			if (request.signal.aborted) return;
			const found = res.data.orders || [];
			setOrders(found);
			if (found.length) {
				const items = found.map(o => ({ orderId: o.id }));
				const body = searchMode === 'phone' ? { phone: query, items } : { items };
				const p = await api.post<BulkPreviewResponse>('/refund/preview/bulk', body, { signal: request.signal });
				if (request.signal.aborted) return;
					const byId: Record<string, PreviewResult> = {};
				let summary: CashbackSummary | null = p.data.cashbackSummary ?? null;
				for (const r of p.data.results) {
					if (r && r.orderId != null) byId[String(r.orderId)] = r;
					// Compatibility fallback for an older backend response.
					const availableBalance = r?.ctxHints?.availableBalance ?? r?.ctxHints?.totalCredits;
					const totalDeducted = r?.ctxHints?.totalDeducted ?? r?.ctxHints?.totalSpentCredits;
					const totalCredited = r?.ctxHints?.totalCredited
						?? (availableBalance != null && totalDeducted != null
							? availableBalance + totalDeducted
							: null);
					if (!summary && (availableBalance != null || totalDeducted != null)) {
						summary = {
							totalCredited,
							totalDeducted: totalDeducted ?? null,
							availableBalance: availableBalance ?? null,
						};
					}
				}
				setPreview(byId);
				setCashbackSummary(summary?.status === 'available' || summary?.status == null ? summary : null);
				setCashbackStatus(p.data.cashbackStatus ?? summary?.status ?? (summary ? 'available' : 'unavailable'));
			}
			setLastFetchedAt(Date.now());
		} catch (err: any) {
			if (!request.signal.aborted) setError(err?.response?.data?.error || 'Failed to fetch orders');
		} finally {
			if (!request.signal.aborted) setLoading(false);
		}
	}

	function refundEnabled(p?: PreviewResult) {
		if (!p || !p.decision) return true; // fallback
		if (p.decision.outcome === 'ALLOW' || p.decision.outcome === 'REQUIRE_APPROVAL') return true;
		return false;
	}

	async function onRefund(orderId: number) {
		try {
			const payloadBase = searchMode === 'phone' ? { phone: query, orderId } : { orderId };
			const total = orders?.find(order => order.id === orderId)?.total_price;
			const payload = { ...payloadBase, amount: total ? Number(total) : undefined, note: confirm.note || undefined };
			const res = await api.post('/refund', payload);
			if (res.status === 200) {
				toast.success('Refund executed successfully');
				lockRefund(orderId);
			} else if (res.status === 202) {
				const pendingId = (res as any).data?.pendingId;
				toast.info('Approval required', { description: `Pending ID: ${pendingId}` });
			}
		} catch (err: any) {
			const msg = err?.response?.data?.error || 'Refund failed';
			toast.error(msg);
		}
	}

	function openPartialDialog(order: OrderSummary) {
		setPartialDlg({ open: true, order });
	}

	function closePartialDialog() {
		setPartialDlg({ open: false, order: null });
	}

	function openTimelineDialog(order: OrderSummary) {
		setTimelineDlg({ open: true, order });
	}

	function closeTimelineDialog() {
		setTimelineDlg({ open: false, order: null });
	}

	function unitPrice(li: OrderLineItem) {
		const n = parseFloat(li.price);
		return Number.isFinite(n) ? n : 0;
	}

	function onToggleLine(orderId: number, li: OrderLineItem, checked: boolean) {
		setSelections(prev => {
			const perOrder = { ...(prev[orderId] || {}) };
			if (!checked) {
				delete perOrder[li.id];
				return { ...prev, [orderId]: perOrder };
			}
			const defaultQty = Math.min(1, li.quantity) || 1;
			const amount = (defaultQty * unitPrice(li)).toFixed(2);
			perOrder[li.id] = { selected: true, quantity: defaultQty, amount };
			return { ...prev, [orderId]: perOrder };
		});
	}

	function onChangeQty(orderId: number, li: OrderLineItem, qty: number) {
		setSelections(prev => {
			const perOrder = { ...(prev[orderId] || {}) };
			const entry = perOrder[li.id];
			if (!entry) return prev;
			const bounded = Math.max(1, Math.min(li.quantity, Math.floor(qty || 0)));
			const newAmount = (bounded * unitPrice(li)).toFixed(2);
			perOrder[li.id] = { ...entry, quantity: bounded, amount: newAmount };
			return { ...prev, [orderId]: perOrder };
		});
	}

	function onChangeAmount(orderId: number, li: OrderLineItem, amountStr: string) {
		setSelections(prev => {
			const perOrder = { ...(prev[orderId] || {}) };
			const entry = perOrder[li.id];
			if (!entry) return prev;
			// sanitize to 2 decimals, keep as string for input UX
			perOrder[li.id] = { ...entry, amount: amountStr };
			return { ...prev, [orderId]: perOrder };
		});
	}

	function buildPartialPayload(orderId: number) {
		const perOrder = selections[orderId] || {};
		const items = Object.entries(perOrder)
			.filter(([, v]) => v.selected)
			.map(([lineItemIdStr, v]) => {
				const lineItemId = Number(lineItemIdStr);
				const amountNum = Number.parseFloat(v.amount);
				return {
					lineItemId,
					quantity: v.quantity,
					// Only include amount if it's a valid number
					...(Number.isFinite(amountNum) ? { amount: Number(amountNum.toFixed(2)) } : {})
				};
			});
		const base = searchMode === 'phone' ? { phone: query } : {};
		return { ...base, orderId, lineItems: items, amount: Number(computePartialTotal(orderId).toFixed(2)) } as const;
	}

	function customerNameFor(order: OrderSummary) {
		const c = order.customer;
		if (!c) return 'Unknown customer';
		const name = [c.first_name, c.last_name].filter(Boolean).join(' ').trim();
		return name || c.email || c.phone || 'Unknown customer';
	}

	function openConfirmFull(order: OrderSummary) {
		const amountLabel = money({ amount: order.total_price || order.current_subtotal_price, currencyCode: order.currency || 'INR' });
		setConfirm({ ...emptyConfirm, open: true, type: 'full', orderId: order.id, amountLabel, customerName: customerNameFor(order) });
	}

	function computePartialTotal(orderId: number) {
		const perOrder = selections[orderId] || {};
		let total = 0;
		for (const v of Object.values(perOrder)) {
			if (!v.selected) continue;
			const amt = Number.parseFloat(v.amount);
			if (Number.isFinite(amt)) total += amt;
		}
		return total;
	}

	function openConfirmPartial(order: OrderSummary) {
		const total = computePartialTotal(order.id);
		if (!Number.isFinite(total) || total <= 0) {
			toast.error('Select at least one line item with a valid amount');
			return;
		}
		const amountLabel = money({ amount: total.toFixed(2), currencyCode: order.currency || 'INR' });
		setConfirm({ ...emptyConfirm, open: true, type: 'partial', orderId: order.id, amountLabel, customerName: customerNameFor(order) });
	}

	async function onConfirmProceed() {
		const orderId = confirm.orderId!;
			try {
				setConfirmLoading(true);
				if (confirm.type === 'full') {
					await onRefund(orderId);
				} else if (confirm.type === 'partial') {
					await onPartialRefund(orderId);
				}
			} finally {
				setConfirmLoading(false);
				setConfirm({ ...emptyConfirm });
			}
	}

	function onConfirmCancel() {
		setConfirm({ ...emptyConfirm });
	}

	// Removed preview selection flow per UX update

	async function onPartialRefund(orderId: number) {
		try {
			const payload = { ...buildPartialPayload(orderId), note: confirm.note || undefined } as any;
			if (!payload.lineItems.length) {
				toast.error('Select at least one line item');
				return;
			}
			const res = await api.post('/refund', payload);
			if (res.status === 200) {
				toast.success('Partial refund executed successfully');
			} else if (res.status === 202) {
				const pendingId = (res as any).data?.pendingId;
				toast.info('Approval required', { description: `Pending ID: ${pendingId}` });
			}
		} catch (err: any) {
			const msg = err?.response?.data?.error || 'Partial refund failed';
			toast.error(msg);
		}
	}

	function openCommentDialog(orderId: number) {
		setCommentDlg({ open: true, orderId, text: '' });
	}

	function closeCommentDialog() {
		setCommentDlg({ open: false, orderId: null, text: '' });
	}

	async function onSubmitComment() {
		if (!commentDlg.orderId || !commentDlg.text.trim()) return;
		try {
			setCommentLoading(true);
			await api.post(`/orders/${commentDlg.orderId}/comment`, { comment: commentDlg.text.trim() });
			toast.success('Comment added to Shopify order notes.');
			closeCommentDialog();
		} catch (err: any) {
			toast.error(err?.response?.data?.error || 'Failed to add comment');
		} finally {
			setCommentLoading(false);
		}
	}

    // Function removed as it was unused


  const resourceName = { singular: 'order', plural: 'orders' };

  const formatCashback = (value: number | null) =>
    value == null ? '—' : `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;


  return (
    <>
      <PageHeading title="Refunds" description="Find Shopify orders, review eligibility, and issue full or partial refunds." />
      <BlockStack gap="500">
        <div className="refund-search">
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">Find an order</Text>
              {!hasTenant && (
                <Banner tone="info">{isStoreLocked ? 'Your account has no assigned shop.' : SELECT_TENANT_MESSAGE}</Banner>
              )}
              {error && <Banner tone="critical">{error}</Banner>}
              <form className="refund-search-form" onSubmit={onSearch}>
                <div className="refund-search-mode">
                  <CustomSelect
                    label="Search by"
                    options={[...searchOptions]}
                    value={searchMode}
                    onChange={(mode) => setSearchMode(mode as typeof searchMode)}
                    disabled={!hasTenant || loading}
                  />
                </div>
                <TextField
                  label="Search orders"
                  labelHidden
                  prefix={<Icon source={SearchIcon} tone="subdued" />}
                  placeholder={searchOptions.find((option) => option.value === searchMode)?.placeholder}
                  autoComplete="off"
                  value={query}
                  onChange={setQuery}
                  clearButton
                  onClearButtonClick={clearSearch}
                  disabled={!hasTenant || loading}
                />
                <Button submit variant="primary" loading={loading} disabled={!hasTenant || !query.trim()}>Search</Button>
              </form>
            </BlockStack>
          </Card>
        </div>

        <Card padding="0">
          <div className="refund-results">
            <div className="refund-tabs" role="group" aria-label="Refund search results">
              <button type="button" onClick={() => setTab(0)} aria-pressed={tab === 0}><Icon source={OrderIcon} /> Orders</button>
              <button type="button" onClick={() => setTab(1)} aria-pressed={tab === 1}><Icon source={CashDollarIcon} /> Cashback</button>
              {can('approveRefund') && hasTenant && (
                <button type="button" onClick={() => setTab(2)} aria-pressed={tab === 2}>Approvals</button>
              )}
            </div>
            {tab === 2 && can('approveRefund') && hasTenant ? <ApprovalQueue onApproved={lockRefund} />
              : tab === 0 && hasTenant && orders && orders.length > 0 ? (
              <IndexTable
                resourceName={resourceName}
                itemCount={orders.length}
                headings={[
                  { title: 'Order' },
                  { title: 'Created' },
                  { title: 'Customer' },
                  { title: 'Subtotal' },
                  { title: 'Eligibility' },
                  ...(canRefund ? [{ title: 'Actions' }] : []),
                ]}
                selectable={false}
              >
                {merged.map(({ order, preview: result }, index) => {
                  const customer = [order.customer?.first_name, order.customer?.last_name].filter(Boolean).join(' ') || 'Unknown customer';
                  const contact = order.customer?.phone || order.customer?.email;
                  const date = new Date(order.created_at);
                  const subtotal = money({ amount: order.current_subtotal_price, currencyCode: order.currency || 'INR' });
                  const outcome = result?.decision?.outcome;
                  const eligibility = outcome === 'DENY' ? <Badge tone="critical">Ineligible</Badge>
                    : outcome === 'ALLOW' ? <Badge tone="success">Eligible</Badge>
                      : outcome === 'REQUIRE_APPROVAL' ? <Badge tone="attention">Approval required</Badge>
                        : <Badge>{loading ? 'Checking' : 'Unavailable'}</Badge>;

                  return (
                    <IndexTable.Row id={String(order.id)} key={order.id} position={index}>
                      <IndexTable.Cell>
                        <UnstyledButton className="order-id-button" onClick={() => openTimelineDialog(order)}>
                          <Text as="span" fontWeight="semibold">{order.name || order.id}</Text>
                          <Text as="p" variant="bodySm" tone="subdued">Details & actions</Text>
                        </UnstyledButton>
                      </IndexTable.Cell>
                      <IndexTable.Cell>
                        <BlockStack gap="050">
                          <Text as="span">{date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
                          <Text as="span" tone="subdued" variant="bodySm">{date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</Text>
                        </BlockStack>
                      </IndexTable.Cell>
                      <IndexTable.Cell>
                        <BlockStack gap="050">
                          <Text as="span" fontWeight="medium">{customer}</Text>
                          {contact && <Text as="span" tone="subdued" variant="bodySm">{contact}</Text>}
                        </BlockStack>
                      </IndexTable.Cell>
                      <IndexTable.Cell><Text as="span" fontWeight="semibold">{subtotal}</Text></IndexTable.Cell>
                      <IndexTable.Cell>
                        <BlockStack gap="100" inlineAlign="start">
                          {eligibility}
                          {result?.decision?.reason && (
                            <Tooltip content={result.decision.reason}>
                              <div className="reason-cell"><Text as="span" tone="subdued" variant="bodySm" truncate>{result.decision.reason}</Text></div>
                            </Tooltip>
                          )}
                        </BlockStack>
                      </IndexTable.Cell>
                      {canRefund && (
                        <IndexTable.Cell>
                          <InlineStack gap="200">
                            <Button size="slim" onClick={() => openConfirmFull(order)} disabled={!!order.refundLocked || !refundEnabled(result)}>Full refund</Button>
                            <Button size="slim" onClick={() => openPartialDialog(order)} disabled={!!order.refundLocked}>Partial refund</Button>
                            <Button size="slim" variant="tertiary" onClick={() => openCommentDialog(order.id)}>Add comment</Button>
                          </InlineStack>
                        </IndexTable.Cell>
                      )}
                    </IndexTable.Row>
                  );
                })}
              </IndexTable>
            ) : tab === 1 && hasTenant && orders?.length && orders[0].customer && orders.every(order => order.customer?.id === orders[0].customer?.id) ? (
              <>
              {cashbackSummary && <div className="refund-cashback">
                <div><Text as="p" tone="subdued">Total credited</Text><Text as="p" variant="headingLg">{formatCashback(cashbackSummary.totalCredited)}</Text></div>
                <div><Text as="p" tone="subdued">Total deducted</Text><Text as="p" variant="headingLg">{formatCashback(cashbackSummary.totalDeducted)}</Text></div>
                <div><Text as="p" tone="subdued">Available balance</Text><Text as="p" variant="headingLg">{formatCashback(cashbackSummary.availableBalance)}</Text></div>
              </div>}
              <Box padding="400"><CustomerHistory key={orders[0].id} orderId={orders[0].id} ledger /></Box>
              </>
            ) : (
              <div className="portal-empty" aria-live="polite">
                <span className="portal-empty-icon"><Icon source={tab === 0 ? SearchIcon : CashDollarIcon} /></span>
                <Text as="h2" variant="headingMd">
                  {loading ? 'Searching…' : tab === 1 ? 'Cashback summary' : orders ? 'No orders found' : 'No orders to display'}
                </Text>
                {!loading && (
                  <p>{tab === 0
                    ? (orders ? 'Check the search term. Orders older than 60 days require Shopify access to all orders.' : 'Search by phone number, order name, or email to see matching orders.')
                    : cashbackStatus === 'not_configured' ? 'Flits cashback is not configured for this environment.'
                      : cashbackStatus === 'multiple_customers' ? 'These orders belong to multiple customers. Search for one customer to see their balance.'
                        : cashbackStatus === 'unavailable' ? 'Cashback information is temporarily unavailable.'
                          : 'Search for a customer to load their cashback details.'}</p>
                )}
              </div>
            )}
          </div>
        </Card>
      </BlockStack>

      {/* Dialogs mapping */}
      <Modal
        open={confirm.open}
        onClose={onConfirmCancel}
        title="Confirm refund"
        primaryAction={{
          content: 'Confirm',
          onAction: onConfirmProceed,
          loading: confirmLoading,
        }}
        secondaryActions={[{ content: 'Cancel', onAction: onConfirmCancel }]}
      >
        <Modal.Section>
          <Text as="p">Are you sure you want to refund this order?</Text>
          <Box paddingBlockStart="200">
            <Text as="p" tone="subdued">Customer: {confirm.customerName}</Text>
            <Text as="p" tone="subdued">Amount: {confirm.amountLabel}</Text>
          </Box>
          <Box paddingBlockStart="400">
            <TextField
              label="Note (optional)"
              placeholder="Why is this refund being issued?"
              multiline={3}
              maxLength={NOTE_MAX_LENGTH}
              showCharacterCount
              autoComplete="off"
              value={confirm.note ?? ''}
              onChange={(v) => setConfirm(prev => ({ ...prev, note: v }))}
              helpText={`Shown as the refund reason on the order in Shopify — the "Refunded" row that otherwise reads "No reason provided".`}
            />
          </Box>
        </Modal.Section>
      </Modal>

      <Modal
         open={partialDlg.open}
         onClose={closePartialDialog}
         title={`Partial refund${partialDlg.order ? ` • ${partialDlg.order.name}` : ''}`}
         primaryAction={{
           content: 'Continue',
           onAction: () => { openConfirmPartial(partialDlg.order!); closePartialDialog(); }
         }}
         secondaryActions={[{ content: 'Cancel', onAction: closePartialDialog }]}
      >
         <Modal.Section>
           <Text as="p">Select line items to refund:</Text>
           <Box paddingBlockStart="200">
             {partialDlg.order?.line_items.map((li) => {
               const entry = (selections[partialDlg.order!.id] || {})[li.id];
               const selected = !!entry?.selected;
               const defaultQty = 1;
               const defaultAmount = (defaultQty * unitPrice(li)).toFixed(2);
               return (
                 <Box key={li.id} padding="200" borderBlockEndWidth="100" borderColor="border">
                   <InlineStack gap="300" align="space-between" blockAlign="center">
                     <div style={{ flex: 1 }}>
                       <Checkbox label={li.name} checked={selected} onChange={(checked) => onToggleLine(partialDlg.order!.id, li, checked)} />
                       <Text as="p" tone="subdued" variant="bodySm">Available: {li.quantity}</Text>
                     </div>
                     <InlineStack gap="200" align="end">
                       <Box maxWidth="80px">
                         <TextField
                           label="Qty"
                           labelHidden
                           type="number"
                           value={String(entry?.quantity ?? 1)}
                           onChange={(v) => onChangeQty(partialDlg.order!.id, li, Number(v))}
                           disabled={!selected}
                           autoComplete="off"
                         />
                       </Box>
                       <Box maxWidth="120px">
                         <TextField
                           label="Amount"
                           labelHidden
                           type="number"
                           value={entry?.amount ?? defaultAmount}
                           onChange={(v) => onChangeAmount(partialDlg.order!.id, li, v)}
                           disabled={!selected}
                           autoComplete="off"
                         />
                       </Box>
                     </InlineStack>
                   </InlineStack>
                 </Box>
               );
             })}

           </Box>
         </Modal.Section>
      </Modal>

      <Modal
        open={commentDlg.open}
        onClose={closeCommentDialog}
        title="Add comment to Shopify order"
        primaryAction={{
          content: 'Add Comment',
          onAction: onSubmitComment,
          loading: commentLoading,
          disabled: !commentDlg.text.trim(),
        }}
        secondaryActions={[{ content: 'Cancel', onAction: closeCommentDialog }]}
      >
        <Modal.Section>
          <TextField
            label="Comment"
            labelHidden
            placeholder="Add a remark that will be recorded on this order in Shopify..."
            multiline={3}
            autoComplete="off"
            value={commentDlg.text}
            onChange={(v) => setCommentDlg(prev => ({ ...prev, text: v }))}
          />
        </Modal.Section>
      </Modal>

      <OrderTimelineModal
        open={timelineDlg.open}
        order={timelineDlg.order}
        onClose={closeTimelineDialog}
        onLocked={lockRefund}
      />
    </>

	);
}
