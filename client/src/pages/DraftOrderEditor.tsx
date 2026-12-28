import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Page,
  Layout,
  Card,
  BlockStack,
  InlineStack,
  Text,
  Button,
  Banner,
  Badge,
  Thumbnail,
  TextField,
  Select,
  Tag,
  Divider,
  Checkbox,
  SkeletonBodyText,
  Modal,
} from '@shopify/polaris';
import { ImageIcon, MinusIcon, PlusIcon, XIcon } from '@shopify/polaris-icons';
import { toast } from 'sonner';
import api from '../apiClient';
import { SELECT_TENANT_MESSAGE, useAuth } from '../auth/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { TimelineList } from '../components/TimelineEvents';
import { CustomItemModal, CustomerPickerModal, ProductPickerModal } from '../components/DraftOrderPickers';
import type { PickedVariant } from '../components/DraftOrderPickers';
import { money } from '../components/timelineUtils';
import type { Money, TimelineEvent } from '../components/timelineUtils';
import { apiErrorMessage } from '../types/draftOrders';
import type { Calculated, DraftCustomer, DraftDetail, EditorLine } from '../types/draftOrders';
import { statusBadge } from '../components/DraftStatusBadge';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'];
const TIMELINE_PAGE_SIZE = 20;

let lineCounter = 0;
const nextKey = () => `line-${++lineCounter}`;

interface FormState {
  lines: EditorLine[];
  customer: DraftCustomer | null;
  note: string;
  tags: string[];
  currency: string;
}

interface Duplicate {
  source: string;
  customer: DraftCustomer | null;
  lines: Omit<EditorLine, 'key'>[];
  skipped: string[];
  currency: string;
}

const emptyForm = (): FormState => ({ lines: [], customer: null, note: '', tags: [], currency: 'INR' });

function linesFromDraft(draft: DraftDetail): EditorLine[] {
  return draft.lineItems.map((li) => ({
    key: nextKey(),
    variantId: li.custom ? null : li.variantId,
    title: li.name || li.title || 'Item',
    variantTitle: li.variantTitle,
    sku: li.sku,
    imageUrl: li.image?.url || null,
    price: li.unitPrice?.amount ?? '0',
    quantity: li.quantity,
    taxable: li.taxable,
    requiresShipping: li.requiresShipping,
  }));
}

function formFromDraft(draft: DraftDetail): FormState {
  return {
    lines: linesFromDraft(draft),
    customer: draft.customer,
    note: draft.note || '',
    tags: draft.tags || [],
    currency: draft.currencyCode || 'INR',
  };
}

// Strips client-only keys so "did anything change" ignores them.
const withoutKeys = (lines: EditorLine[]) =>
  lines.map((l) => ({
    variantId: l.variantId,
    title: l.title,
    variantTitle: l.variantTitle,
    sku: l.sku,
    imageUrl: l.imageUrl,
    price: l.price,
    quantity: l.quantity,
    taxable: l.taxable,
    requiresShipping: l.requiresShipping,
  }));

const fingerprint = (f: FormState) => JSON.stringify({ ...f, lines: withoutKeys(f.lines) });

function buildPayload(form: FormState) {
  return {
    lineItems: form.lines.map((l) =>
      l.variantId
        ? { variantId: l.variantId, quantity: l.quantity }
        : { title: l.title, price: l.price, quantity: l.quantity, taxable: l.taxable, requiresShipping: l.requiresShipping }
    ),
    customerId: form.customer?.id,
    note: form.note,
    tags: form.tags,
    currencyCode: form.currency,
  };
}

function lineTotal(line: EditorLine, currency: string): Money | null {
  const unit = Number(line.price);
  if (!Number.isFinite(unit)) return null;
  return { amount: (unit * line.quantity).toFixed(2), currencyCode: currency };
}

export default function DraftOrderEditor() {
  const { specificTenantId } = useAuth();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  if (!specificTenantId) {
    return (
      <Page title="Draft order" backAction={{ content: 'Draft orders', onAction: () => navigate('/draft-orders') }}>
        <Banner tone="info">{SELECT_TENANT_MESSAGE}</Banner>
      </Page>
    );
  }
  return <DraftOrderForm key={`${specificTenantId}:${id || 'new'}`} />;
}

function DraftOrderForm() {
  const { specificTenantId } = useAuth();
  const { state } = useLocation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isNew = !id || id === 'new';
  const duplicate: Duplicate | null = isNew && state?.tenantId === specificTenantId ? state.duplicate : null;

  const [draft, setDraft] = useState<DraftDetail | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [baseline, setBaseline] = useState<string>(fingerprint(emptyForm()));
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<null | 'paid' | 'later' | 'invoice' | 'delete'>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [calc, setCalc] = useState<Calculated | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcLoading, setCalcLoading] = useState(false);

  const [paymentDueLater, setPaymentDueLater] = useState(false);
  const [tagInput, setTagInput] = useState('');

  const [productsOpen, setProductsOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'paid' | 'later' | 'delete'>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceTo, setInvoiceTo] = useState('');
  const [invoiceSubject, setInvoiceSubject] = useState('');
  const [invoiceMessage, setInvoiceMessage] = useState('');

  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [eventsPage, setEventsPage] = useState<{ hasNextPage: boolean; endCursor: string | null }>({
    hasNextPage: false,
    endCursor: null,
  });
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsLoadingMore, setEventsLoadingMore] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const dirty = fingerprint(form) !== baseline;
  const readOnly = draft?.status === 'COMPLETED';
  const currency = form.currency;

  const applyDraft = useCallback((d: DraftDetail) => {
    const next = formFromDraft(d);
    setDraft(d);
    setForm(next);
    setBaseline(fingerprint(next));
  }, []);

  // ---- load existing draft -------------------------------------------------
  useEffect(() => {
    if (isNew) {
      setDraft(null);
      setForm(duplicate ? {
        ...emptyForm(),
        lines: duplicate.lines.map(line => ({ ...line, key: nextKey() })),
        customer: duplicate.customer,
        currency: duplicate.currency,
      } : emptyForm());
      setBaseline(fingerprint(emptyForm()));
      setLoading(false);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .get<{ draftOrder: DraftDetail }>(`/draft-orders/${id}`)
      .then((res) => {
        if (!cancelled) applyDraft(res.data.draftOrder);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(apiErrorMessage(err, 'Failed to load the draft order.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, isNew, applyDraft, duplicate]);

  // ---- timeline ------------------------------------------------------------
  const loadTimeline = useCallback(async (draftId: number | string, cursor: string | null) => {
    const first = !cursor;
    if (first) setEventsLoading(true);
    else setEventsLoadingMore(true);
    setEventsError(null);
    try {
      const res = await api.get<{ events: TimelineEvent[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }>(
        `/draft-orders/${draftId}/timeline`,
        { params: { limit: TIMELINE_PAGE_SIZE, ...(cursor ? { cursor } : {}) } }
      );
      setEvents((prev) => (first ? res.data.events : [...prev, ...res.data.events]));
      setEventsPage(res.data.pageInfo);
    } catch (err) {
      setEventsError(apiErrorMessage(err, 'Failed to load the timeline.'));
      if (first) setEvents([]);
    } finally {
      setEventsLoading(false);
      setEventsLoadingMore(false);
    }
  }, []);

  const draftId = draft?.id ?? null;
  useEffect(() => {
    if (draftId != null) loadTimeline(draftId, null);
    else {
      setEvents([]);
      setEventsPage({ hasNextPage: false, endCursor: null });
    }
  }, [draftId, loadTimeline]);

  // ---- live totals ---------------------------------------------------------
  const calcSeq = useRef(0);
  const calcInput = useMemo(
    () => JSON.stringify({ l: withoutKeys(form.lines), c: form.customer?.id, cur: form.currency }),
    [form.lines, form.customer?.id, form.currency]
  );

  useEffect(() => {
    if (form.lines.length === 0) {
      setCalc(null);
      setCalcError(null);
      setCalcLoading(false);
      return;
    }
    const mine = ++calcSeq.current;
    setCalcLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.post<{ calculated: Calculated | null }>('/draft-orders/calculate', buildPayload(form));
        if (mine !== calcSeq.current) return;
        setCalc(res.data.calculated);
        setCalcError(null);
      } catch (err) {
        if (mine !== calcSeq.current) return;
        setCalc(null);
        setCalcError(apiErrorMessage(err, 'Could not calculate totals.'));
      } finally {
        if (mine === calcSeq.current) setCalcLoading(false);
      }
    }, 500);
    return () => clearTimeout(timer);
    // `calcInput` captures exactly the fields the calculation depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calcInput]);

  // ---- form helpers --------------------------------------------------------
  const patch = (changes: Partial<FormState>) => setForm((f) => ({ ...f, ...changes }));

  const updateLine = (key: string, changes: Partial<EditorLine>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...changes } : l)) }));

  const removeLine = (key: string) => setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }));

  const addVariants = (picked: PickedVariant[]) => {
    setForm((f) => {
      const lines = f.lines.map((l) => ({ ...l }));
      for (const { product, variant } of picked) {
        const existing = lines.find((l) => l.variantId === variant.id);
        if (existing) {
          existing.quantity += 1;
          continue;
        }
        const variantLabel = variant.title && variant.title !== 'Default Title' ? variant.title : null;
        lines.push({
          key: nextKey(),
          variantId: variant.id,
          title: product.title || 'Product',
          variantTitle: variantLabel,
          sku: variant.sku,
          imageUrl: variant.image?.url || product.image?.url || null,
          price: variant.price ?? '0',
          quantity: 1,
          taxable: true,
          requiresShipping: true,
        });
      }
      return { ...f, lines };
    });
    setProductsOpen(false);
  };

  const addTag = () => {
    const tag = tagInput.trim();
    if (!tag) return;
    if (!form.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) patch({ tags: [...form.tags, tag] });
    setTagInput('');
  };

  // ---- actions -------------------------------------------------------------
  const save = async () => {
    setSaving(true);
    setActionError(null);
    try {
      if (isNew) {
        const res = await api.post<{ draftOrder: DraftDetail }>('/draft-orders', buildPayload(form));
        toast.success(`Created ${res.data.draftOrder.name || 'draft order'}`);
        navigate(`/draft-orders/${res.data.draftOrder.id}`, { replace: true });
      } else {
        const res = await api.patch<{ draftOrder: DraftDetail }>(`/draft-orders/${id}`, buildPayload(form));
        applyDraft(res.data.draftOrder);
        toast.success('Draft order saved');
        loadTimeline(res.data.draftOrder.id, null);
      }
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to save the draft order.'));
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (duplicate) {
      navigate('/draft-orders/new', { replace: true, state: null });
    }
    const next = draft ? formFromDraft(draft) : emptyForm();
    setForm(next);
    setBaseline(fingerprint(next));
    setActionError(null);
  };

  const complete = async (pending: boolean) => {
    if (!draft) return;
    setBusyAction(pending ? 'later' : 'paid');
    setActionError(null);
    try {
      const res = await api.post<{ draftOrder: DraftDetail }>(`/draft-orders/${draft.id}/complete`, {
        paymentPending: pending,
      });
      applyDraft(res.data.draftOrder);
      toast.success(
        res.data.draftOrder.order?.name
          ? `Order ${res.data.draftOrder.order.name} created`
          : pending
            ? 'Order created, payment due later'
            : 'Marked as paid'
      );
      loadTimeline(res.data.draftOrder.id, null);
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to complete the draft order.'));
    } finally {
      setConfirm(null);
      setBusyAction(null);
    }
  };

  const openInvoice = () => {
    setInvoiceTo(form.customer?.email || draft?.email || '');
    setInvoiceSubject('');
    setInvoiceMessage('');
    setInvoiceOpen(true);
  };

  const sendInvoice = async () => {
    if (!draft) return;
    setBusyAction('invoice');
    setActionError(null);
    try {
      const res = await api.post<{ draftOrder: DraftDetail }>(`/draft-orders/${draft.id}/invoice`, {
        to: invoiceTo.trim() || undefined,
        subject: invoiceSubject.trim() || undefined,
        message: invoiceMessage.trim() || undefined,
      });
      applyDraft(res.data.draftOrder);
      toast.success(`Invoice sent${invoiceTo.trim() ? ` to ${invoiceTo.trim()}` : ''}`);
      loadTimeline(res.data.draftOrder.id, null);
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to send the invoice.'));
    } finally {
      setInvoiceOpen(false);
      setBusyAction(null);
    }
  };

  const remove = async () => {
    if (!draft) return;
    setBusyAction('delete');
    try {
      await api.delete(`/draft-orders/${draft.id}`);
      toast.success(`Deleted ${draft.name || 'draft order'}`);
      navigate('/draft-orders', { replace: true });
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to delete the draft order.'));
      setConfirm(null);
      setBusyAction(null);
    }
  };

  // ---- render --------------------------------------------------------------
  const currencyOptions = (CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]).map((c) => ({
    label: c,
    value: c,
  }));

  const hasLines = form.lines.length > 0;
  const canAct = !!draft && !dirty && !saving && !readOnly && hasLines;
  const actBlockedReason = !draft ? 'Save the draft first.' : dirty ? 'Save your changes first.' : undefined;
  const itemCount = form.lines.reduce((n, l) => n + l.quantity, 0);
  const fallbackSubtotal: Money = {
    amount: form.lines.reduce((sum, l) => sum + (Number(l.price) || 0) * l.quantity, 0).toFixed(2),
    currencyCode: currency,
  };

  const title = isNew ? 'Create order' : draft?.name || 'Draft order';

  if (loading) {
    return (
      <Page title="Draft order" backAction={{ content: 'Draft orders', onAction: () => navigate('/draft-orders') }}>
        <Card>
          <SkeletonBodyText lines={8} />
        </Card>
      </Page>
    );
  }

  if (loadError) {
    return (
      <Page title="Draft order" backAction={{ content: 'Draft orders', onAction: () => navigate('/draft-orders') }}>
        <Banner tone="critical">{loadError}</Banner>
      </Page>
    );
  }

  return (
    <Page
      title={title}
      titleMetadata={draft ? statusBadge(draft.status) : undefined}
      backAction={{ content: 'Draft orders', onAction: () => navigate('/draft-orders') }}
      secondaryActions={
        draft && !readOnly
          ? [{ content: 'Delete', destructive: true, onAction: () => setConfirm('delete') }]
          : undefined
      }
    >
      {duplicate && (
        <Banner tone={duplicate.skipped.length ? 'warning' : 'info'}>
          Draft from {duplicate.source}. Review current prices and availability before saving.
          {duplicate.skipped.length > 0 && <p>Unavailable or custom items omitted: {duplicate.skipped.join(', ')}</p>}
        </Banner>
      )}
      {dirty && !readOnly && (
        <div className="draft-save-bar">
          <Text as="span" fontWeight="semibold">Unsaved changes</Text>
          <Button size="slim" onClick={discard} disabled={saving}>Discard</Button>
          <Button size="slim" variant="primary" onClick={save} loading={saving} disabled={!hasLines}>Save draft</Button>
        </div>
      )}

      <Layout>
        <Layout.Section>
          <BlockStack gap="400">
            {actionError && (
              <Banner tone="critical" onDismiss={() => setActionError(null)}>
                {actionError}
              </Banner>
            )}
            {readOnly && (
              <Banner tone="success">
                This draft was completed{draft?.order?.name ? ` as order ${draft.order.name}` : ''}. Completed drafts
                can't be edited.
              </Banner>
            )}

            {/* Products */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">Products</Text>
                  {!readOnly && (
                    <InlineStack gap="200">
                      <Button onClick={() => setProductsOpen(true)}>Add product</Button>
                      <Button onClick={() => setCustomOpen(true)}>Custom item</Button>
                    </InlineStack>
                  )}
                </InlineStack>

                {!hasLines ? (
                  <Text as="p" tone="subdued">No products added yet.</Text>
                ) : (
                  <BlockStack gap="300">
                    {form.lines.map((line, index) => (
                      <BlockStack key={line.key} gap="300">
                        {index > 0 && <Divider />}
                        <div className="draft-item-row">
                          <Thumbnail size="small" source={line.imageUrl || ImageIcon} alt={line.title} />
                          <div className="draft-item-title">
                            <BlockStack gap="050">
                              <Text as="span" fontWeight="semibold">{line.title}</Text>
                              {line.variantTitle && (
                                <Text as="span" variant="bodySm" tone="subdued">{line.variantTitle}</Text>
                              )}
                              {line.sku && <Text as="span" variant="bodySm" tone="subdued">{line.sku}</Text>}
                              {!line.variantId && <Badge>Custom item</Badge>}
                            </BlockStack>
                          </div>

                          <div>
                            {line.variantId || readOnly ? (
                              <Text as="span" alignment="end">{money({ amount: line.price, currencyCode: currency })}</Text>
                            ) : (
                              <TextField
                                label="Price"
                                labelHidden
                                autoComplete="off"
                                prefix="₹"
                                value={line.price}
                                onChange={(v) => updateLine(line.key, { price: v })}
                                error={/^\d+(\.\d{1,2})?$/.test(line.price.trim()) ? undefined : true}
                              />
                            )}
                          </div>

                          <InlineStack gap="100" blockAlign="center" wrap={false}>
                            <Button
                              icon={MinusIcon}
                              size="slim"
                              accessibilityLabel="Decrease quantity"
                              disabled={readOnly || line.quantity <= 1}
                              onClick={() => updateLine(line.key, { quantity: line.quantity - 1 })}
                            />
                            <div style={{ minWidth: 28, textAlign: 'center' }}>
                              <Text as="span">{line.quantity}</Text>
                            </div>
                            <Button
                              icon={PlusIcon}
                              size="slim"
                              accessibilityLabel="Increase quantity"
                              disabled={readOnly || line.quantity >= 9999}
                              onClick={() => updateLine(line.key, { quantity: line.quantity + 1 })}
                            />
                          </InlineStack>

                          <div className="draft-item-total">
                            <Text as="span">{money(lineTotal(line, currency))}</Text>
                          </div>
                          {!readOnly && (
                            <Button
                              icon={XIcon}
                              variant="tertiary"
                              accessibilityLabel={`Remove ${line.title}`}
                              onClick={() => removeLine(line.key)}
                            />
                          )}
                        </div>
                      </BlockStack>
                    ))}
                  </BlockStack>
                )}
              </BlockStack>
            </Card>

            {/* Payment */}
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h2" variant="headingMd">Payment</Text>
                  {!readOnly && (
                    <InlineStack gap="200">
                      <Button onClick={openInvoice} disabled={!canAct} loading={busyAction === 'invoice'}>
                        Send invoice
                      </Button>
                      {paymentDueLater ? (
                        <Button
                          variant="primary"
                          onClick={() => setConfirm('later')}
                          disabled={!canAct}
                          loading={busyAction === 'later'}
                        >
                          Create order
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          onClick={() => setConfirm('paid')}
                          disabled={!canAct}
                          loading={busyAction === 'paid'}
                        >
                          Mark as paid
                        </Button>
                      )}
                    </InlineStack>
                  )}
                </InlineStack>

                {actBlockedReason && hasLines && !readOnly && (
                  <Text as="p" variant="bodySm" tone="subdued">{actBlockedReason}</Text>
                )}
                {calcError && <Banner tone="warning">{calcError}</Banner>}

                <BlockStack gap="150">
                  <InlineStack align="space-between">
                    <Text as="span" tone="subdued">
                      Subtotal{hasLines ? ` · ${itemCount} item${itemCount === 1 ? '' : 's'}` : ''}
                    </Text>
                    <Text as="span">{money(calc?.subtotal || fallbackSubtotal)}</Text>
                  </InlineStack>
                  <InlineStack align="space-between">
                    <Text as="span" tone="subdued">
                      Estimated tax{calcLoading ? ' (updating…)' : ''}
                    </Text>
                    <Text as="span">
                      {calc?.tax ? money(calc.tax) : '—'}
                      {calc?.taxesIncluded ? ' · included' : ''}
                    </Text>
                  </InlineStack>
                  <Divider />
                  <InlineStack align="space-between">
                    <Text as="span" fontWeight="semibold">Total</Text>
                    <Text as="span" fontWeight="semibold">{money(calc?.total || fallbackSubtotal)}</Text>
                  </InlineStack>
                </BlockStack>

                {!readOnly && (
                  <>
                    <Divider />
                    <Checkbox
                      label="Payment due later"
                      helpText="Creates the order with payment still pending instead of marking it paid."
                      checked={paymentDueLater}
                      onChange={setPaymentDueLater}
                    />
                  </>
                )}
              </BlockStack>
            </Card>

            {/* Timeline */}
            {draft && (
              <Card>
                <BlockStack gap="300">
                  <Text as="h2" variant="headingMd">Timeline</Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Read-only. Use Notes to leave information for your team.
                  </Text>
                  {eventsError && <Banner tone="critical">{eventsError}</Banner>}
                  <TimelineList
                    events={events}
                    loading={eventsLoading}
                    loadingMore={eventsLoadingMore}
                    hasNextPage={eventsPage.hasNextPage}
                    onLoadMore={() => draftId != null && loadTimeline(draftId, eventsPage.endCursor)}
                    emptyText="No timeline events yet."
                    showEmpty={!eventsError}
                  />
                </BlockStack>
              </Card>
            )}
          </BlockStack>
        </Layout.Section>

        <Layout.Section variant="oneThird">
          <BlockStack gap="400">
            <Card>
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h3" variant="headingSm">Contact details</Text>
                  {!readOnly && (
                    <Button variant="plain" onClick={() => setCustomerOpen(true)}>
                      {form.customer ? 'Change' : 'Add customer'}
                    </Button>
                  )}
                </InlineStack>
                {form.customer ? (
                  <InlineStack align="space-between" blockAlign="start" wrap={false}>
                    <BlockStack gap="050">
                      <Text as="span" fontWeight="semibold">{form.customer.name || 'Customer'}</Text>
                      {form.customer.email && <Text as="span" variant="bodySm">{form.customer.email}</Text>}
                      {form.customer.phone && <Text as="span" variant="bodySm" tone="subdued">{form.customer.phone}</Text>}
                    </BlockStack>
                    {!readOnly && (
                      <Button
                        icon={XIcon}
                        variant="tertiary"
                        accessibilityLabel="Remove customer"
                        onClick={() => patch({ customer: null })}
                      />
                    )}
                  </InlineStack>
                ) : (
                  <Text as="p" tone="subdued">No customer selected.</Text>
                )}
                {draft?.customer && !form.customer && (
                  <Text as="p" variant="bodySm" tone="subdued">
                    Shopify keeps the saved customer unless you pick a different one.
                  </Text>
                )}
              </BlockStack>
            </Card>

            <Card>
              <TextField
                label="Notes"
                multiline={3}
                autoComplete="off"
                value={form.note}
                onChange={(v) => patch({ note: v })}
                disabled={readOnly}
                maxLength={5000}
              />
            </Card>

            <Card>
              <BlockStack gap="300">
                <Select
                  label="Currency"
                  options={currencyOptions}
                  value={currency}
                  onChange={(v) => patch({ currency: v })}
                  disabled={readOnly}
                />
                <div
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                >
                  <TextField
                    label="Tags"
                    autoComplete="off"
                    value={tagInput}
                    onChange={setTagInput}
                    onBlur={addTag}
                    disabled={readOnly}
                    placeholder="Type a tag and press Enter"
                  />
                </div>
                {form.tags.length > 0 && (
                  <InlineStack gap="100">
                    {form.tags.map((tag) =>
                      readOnly ? (
                        <Badge key={tag}>{tag}</Badge>
                      ) : (
                        <Tag key={tag} onRemove={() => patch({ tags: form.tags.filter((t) => t !== tag) })}>
                          {tag}
                        </Tag>
                      )
                    )}
                  </InlineStack>
                )}
              </BlockStack>
            </Card>

            {isNew && (
              <Button variant="primary" fullWidth onClick={save} loading={saving} disabled={!hasLines}>
                Save draft order
              </Button>
            )}
          </BlockStack>
        </Layout.Section>
      </Layout>

      <ProductPickerModal open={productsOpen} onClose={() => setProductsOpen(false)} onAdd={addVariants} />
      <CustomItemModal
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        onAdd={(item) => {
          setForm((f) => ({
            ...f,
            lines: [
              ...f.lines,
              {
                key: nextKey(),
                variantId: null,
                title: item.title,
                variantTitle: null,
                sku: null,
                imageUrl: null,
                price: item.price,
                quantity: item.quantity,
                taxable: item.taxable,
                requiresShipping: false,
              },
            ],
          }));
          setCustomOpen(false);
        }}
      />
      <CustomerPickerModal
        open={customerOpen}
        onClose={() => setCustomerOpen(false)}
        onPick={(customer) => {
          patch({ customer });
          setCustomerOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirm === 'paid'}
        title="Mark as paid"
        message={`Create an order from ${draft?.name || 'this draft'} and mark it as paid? This can't be undone from here.`}
        confirmLabel="Mark as paid"
        loading={busyAction === 'paid'}
        onConfirm={() => complete(false)}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'later'}
        title="Create order, payment due later"
        message={`Create an order from ${draft?.name || 'this draft'} with payment still pending?`}
        confirmLabel="Create order"
        loading={busyAction === 'later'}
        onConfirm={() => complete(true)}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        title="Delete draft order"
        message={`Delete ${draft?.name || 'this draft order'}? This also removes it from Shopify and can't be undone.`}
        confirmLabel="Delete"
        destructive
        loading={busyAction === 'delete'}
        onConfirm={remove}
        onCancel={() => setConfirm(null)}
      />

      <Modal
        open={invoiceOpen}
        onClose={() => setInvoiceOpen(false)}
        title="Send invoice"
        primaryAction={{
          content: 'Send invoice',
          onAction: sendInvoice,
          loading: busyAction === 'invoice',
          disabled: !invoiceTo.trim(),
        }}
        secondaryActions={[{ content: 'Cancel', onAction: () => setInvoiceOpen(false) }]}
      >
        <Modal.Section>
          <BlockStack gap="300">
            <TextField label="To" type="email" autoComplete="off" value={invoiceTo} onChange={setInvoiceTo} />
            <TextField
              label="Subject (optional)"
              autoComplete="off"
              value={invoiceSubject}
              onChange={setInvoiceSubject}
            />
            <TextField
              label="Message (optional)"
              multiline={3}
              autoComplete="off"
              value={invoiceMessage}
              onChange={setInvoiceMessage}
            />
            <Text as="p" variant="bodySm" tone="subdued">
              This sends a real email to the customer.
            </Text>
          </BlockStack>
        </Modal.Section>
      </Modal>
    </Page>
  );
}
