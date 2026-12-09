import { useEffect, useState } from 'react';
import { Box, Card, Text, BlockStack, InlineStack, TextField, Button, Banner, IndexTable, Pagination, Icon, Badge, Tooltip } from '@shopify/polaris';
import { CustomSelect } from '../components/CustomSelect';
import { SearchIcon, ExportIcon } from '@shopify/polaris-icons';
import { toast } from 'sonner';
import api from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { money } from '../components/timelineUtils';
import type { AxiosError } from 'axios';

type ApiError = AxiosError<{ error?: string }>;

type User = { _id: string; name?: string; email?: string; role?: string };
type Tenant = { _id: string; name: string; shopDomain?: string };
type ListResponse<T> = { status: string; results: number; data: { data: T[] } };

type LogRow = {
  id: string;
  customerName: string;
  contact: string;
  contactType: 'phone' | 'email' | 'other';
  orderId: string;
  orderName: string;
  shop: string;
  amount: number | null;
  partial: boolean;
  action: 'refund' | 'approve';
  agent: string;
  at: string;
  note: string;
};

type LogResponse = { status: string; rows: LogRow[]; total: number; page: number; limit: number };

type Filters = { q: string; from: string; to: string; agent: string; shop: string };
const EMPTY: Filters = { q: '', from: '', to: '', agent: '', shop: '' };

// A picked calendar day means that day in the viewer's own time zone.
function startOfDayIso(day: string): string | undefined {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}
function endOfDayIso(day: string): string | undefined {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

function formatDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
}

export default function AdminActivity() {
  const { selectedTenantId, user } = useAuth();
  // Only the cross-store admins can pick a shop here; brand roles always see their own.
  const canSwitchShop = ['global_admin', 'platform_admin'].includes(String(user?.role || '').toLowerCase());

  // `draft` is what the inputs show; `applied` is what the table (and the CSV) reflect.
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [shops, setShops] = useState<Tenant[]>([]);
  const [agents, setAgents] = useState<User[]>([]);
  const [loadingFilterOptions, setLoadingFilterOptions] = useState(false);

  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const limit = 20;

  const setField = (key: keyof Filters) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const shopOptions = canSwitchShop
    ? [{ label: 'All shops', value: '' }, ...shops.map((t) => ({ label: t.name, value: t._id }))]
    : [{ label: 'Assigned shop', value: '' }];
  const agentOptions = [
    { label: 'All agents', value: '' },
    ...agents.map((p) => ({ label: p.name || p.email || p._id, value: p._id })),
  ];

  function tenantHeader(f: Filters) {
    const tenantId = f.shop || selectedTenantId || (canSwitchShop ? 'ALL' : undefined);
    return tenantId ? { 'x-tenant-id': tenantId } : undefined;
  }

  function paramsFor(f: Filters) {
    const p: Record<string, string> = {};
    if (f.q.trim()) p.q = f.q.trim();
    if (f.from) { const v = startOfDayIso(f.from); if (v) p.from = v; }
    if (f.to) { const v = endOfDayIso(f.to); if (v) p.to = v; }
    if (f.agent) p.user = f.agent;
    return p;
  }

  async function loadLog(requestedPage: number, f: Filters) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<LogResponse>('/refund-stats/log', {
        params: { ...paramsFor(f), page: requestedPage, limit },
        headers: tenantHeader(f),
      });
      setRows(res.data.rows || []);
      setTotal(res.data.total || 0);
      setPage(requestedPage);
    } catch (e) {
      const err = e as ApiError;
      setRows([]);
      setTotal(0);
      if (err.response?.status === 403) setError("You don't have permission to view activity logs.");
      else setError(err.response?.data?.error || 'Failed to load activity logs');
    } finally {
      setLoading(false);
    }
  }

  async function exportCsv() {
    setExporting(true);
    setError(null);
    try {
      const res = await api.get('/refund-stats/log/export', {
        params: paramsFor(applied),
        headers: tenantHeader(applied),
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `activity-logs-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const count = res.headers['x-export-rows'];
      if (res.headers['x-export-truncated'] === 'true') {
        toast.warning(`Exported the newest ${count || '10,000'} rows only. Narrow the filters to export the rest.`);
      } else {
        toast.success(`Exported ${count ?? ''} rows`.replace('  ', ' '));
      }
    } catch (e) {
      const err = e as AxiosError;
      // Errors on a blob request arrive as a Blob; try to read the message out of it.
      let msg = 'Failed to export CSV';
      try {
        const text = await (err.response?.data as Blob | undefined)?.text?.();
        if (text) msg = JSON.parse(text)?.error || msg;
      } catch { /* keep default */ }
      if (err.response?.status === 403) msg = "You don't have permission to export activity logs.";
      setError(msg);
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    loadLog(1, EMPTY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let mounted = true;
    async function loadFilterOptions() {
      setLoadingFilterOptions(true);
      try {
        const [tenantResult, userResult] = await Promise.allSettled([
          api.get<ListResponse<Tenant>>('/tenants', { params: { limit: 200, fields: 'name,shopDomain' } }),
          api.get<ListResponse<User>>('/users', { params: { limit: 200, fields: 'name,email,role' } }),
        ]);
        if (!mounted) return;
        setShops(tenantResult.status === 'fulfilled' ? tenantResult.value.data?.data?.data || [] : []);
        setAgents(userResult.status === 'fulfilled'
          ? (userResult.value.data?.data?.data || []).filter((p) => ['brand_admin', 'brand_user', 'refund_agent'].includes(String(p.role)))
          : []);
      } finally {
        if (mounted) setLoadingFilterOptions(false);
      }
    }
    loadFilterOptions();
    return () => { mounted = false; };
  }, []);

  function applyFilters() {
    setApplied(draft);
    loadLog(1, draft);
  }

  function clearFilters() {
    setDraft(EMPTY);
    setApplied(EMPTY);
    loadLog(1, EMPTY);
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <Box>
      <Box paddingBlockEnd="400">
        <Text as="h1" variant="headingLg">Activity Logs</Text>
      </Box>

      <BlockStack gap="400">
        <Card>
          <BlockStack gap="300">
            {error && <Banner tone="critical" onDismiss={() => setError(null)}>{error}</Banner>}
            <form onSubmit={(e) => { e.preventDefault(); applyFilters(); }}>
              <InlineStack gap="300" blockAlign="center" wrap>
                <Box minWidth="280px">
                  <TextField
                    label="Search"
                    labelHidden
                    prefix={<Icon source={SearchIcon} tone="subdued" />}
                    placeholder="Search name, phone, email or order ID"
                    value={draft.q}
                    onChange={setField('q')}
                    autoComplete="off"
                    clearButton
                    onClearButtonClick={() => setField('q')('')}
                  />
                </Box>
                <Box minWidth="150px">
                  <TextField label="From date" labelHidden type="date" value={draft.from} onChange={setField('from')} autoComplete="off" max={draft.to || undefined} />
                </Box>
                <Box minWidth="150px">
                  <TextField label="To date" labelHidden type="date" value={draft.to} onChange={setField('to')} autoComplete="off" min={draft.from || undefined} />
                </Box>
                <Box minWidth="150px">
                  <CustomSelect options={shopOptions} value={draft.shop} onChange={setField('shop')} disabled={loadingFilterOptions || !canSwitchShop} placeholder="Select Shop" />
                </Box>
                <Box minWidth="150px">
                  <CustomSelect options={agentOptions} value={draft.agent} onChange={setField('agent')} disabled={loadingFilterOptions} placeholder="Agent" />
                </Box>
                <Button submit variant="primary" disabled={loading}>Search</Button>
                <Button onClick={clearFilters} disabled={loading}>Clear</Button>
              </InlineStack>
            </form>
          </BlockStack>
        </Card>

        <Card padding="0">
          <Box padding="400" borderBlockEndWidth="100" borderColor="border">
            <InlineStack align="space-between" blockAlign="center">
              <Text as="h3" variant="headingMd">Results{rows ? ` (${total.toLocaleString('en-IN')})` : ''}</Text>
              <Tooltip content="Downloads every row matching the filters currently applied (not just this page).">
                <Button icon={ExportIcon} onClick={exportCsv} loading={exporting} disabled={loading || total === 0}>Export CSV</Button>
              </Tooltip>
            </InlineStack>
          </Box>
          <IndexTable
            resourceName={{ singular: 'refund', plural: 'refunds' }}
            itemCount={rows?.length || 0}
            loading={loading}
            headings={[
              { title: 'Date' },
              { title: 'Customer' },
              { title: 'Phone / Email' },
              { title: 'Order ID' },
              { title: 'Shop' },
              { title: 'Amount' },
              { title: 'Type' },
              { title: 'Agent' },
              { title: 'Note' },
            ]}
            selectable={false}
          >
            {rows?.map((r, index) => (
              <IndexTable.Row id={r.id} key={r.id} position={index}>
                <IndexTable.Cell>{formatDate(r.at)}</IndexTable.Cell>
                <IndexTable.Cell>
                  <Text as="span" fontWeight="semibold">{r.customerName || '—'}</Text>
                </IndexTable.Cell>
                <IndexTable.Cell>{r.contact || '—'}</IndexTable.Cell>
                <IndexTable.Cell>
                  <Text as="span" fontWeight="semibold">{r.orderName || r.orderId || '—'}</Text>
                </IndexTable.Cell>
                <IndexTable.Cell>{r.shop || '—'}</IndexTable.Cell>
                <IndexTable.Cell>{r.amount == null ? '—' : money({ amount: String(r.amount), currencyCode: 'INR' })}</IndexTable.Cell>
                <IndexTable.Cell>
                  {r.action === 'approve' ? <Badge tone="info">Approved</Badge> : r.partial ? <Badge tone="attention">Partial</Badge> : <Badge>Full</Badge>}
                </IndexTable.Cell>
                <IndexTable.Cell>{r.agent || '—'}</IndexTable.Cell>
                <IndexTable.Cell>
                  {r.note ? (
                    <Tooltip content={r.note}>
                      <Text as="span" truncate>{r.note.length > 40 ? `${r.note.slice(0, 40)}…` : r.note}</Text>
                    </Tooltip>
                  ) : '—'}
                </IndexTable.Cell>
              </IndexTable.Row>
            ))}
          </IndexTable>

          {rows && rows.length === 0 && !loading && (
            <Box padding="600">
              <InlineStack align="center"><Text as="p" tone="subdued">No refunds match these filters.</Text></InlineStack>
            </Box>
          )}

          <Box padding="400" borderBlockStartWidth="100" borderColor="border">
            <InlineStack align="center" gap="300" blockAlign="center">
              <Pagination
                hasPrevious={page > 1}
                onPrevious={() => loadLog(page - 1, applied)}
                hasNext={page < totalPages}
                onNext={() => loadLog(page + 1, applied)}
              />
              <Text as="span" tone="subdued">Page {page} of {totalPages}</Text>
            </InlineStack>
          </Box>
        </Card>
      </BlockStack>
    </Box>
  );
}
