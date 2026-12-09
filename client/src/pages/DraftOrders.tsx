import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Page,
  Card,
  IndexTable,
  Text,
  Badge,
  Banner,
  TextField,
  Button,
  InlineStack,
  BlockStack,
  Box,
  EmptyState,
} from '@shopify/polaris';
import { SearchIcon, DeleteIcon } from '@shopify/polaris-icons';
import { toast } from 'sonner';
import api from '../apiClient';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { money } from '../components/timelineUtils';
import { statusBadge } from '../components/DraftStatusBadge';
import { apiErrorMessage } from '../types/draftOrders';
import type { DraftSummary } from '../types/draftOrders';

const PAGE_SIZE = 25;

function dateLabel(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
}

export default function DraftOrders() {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  // Cursor stack: cursors[i] is the cursor that loads page i (null = first page).
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DraftSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async (cursor: string | null, q: string) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/draft-orders', {
        params: { limit: PAGE_SIZE, ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) },
      });
      if (seq !== requestSeq.current) return;
      setDrafts(res.data?.draftOrders || []);
      setHasNext(res.data?.pageInfo?.hasNextPage === true);
      setNextCursor(res.data?.pageInfo?.endCursor || null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setDrafts([]);
      setHasNext(false);
      setError(apiErrorMessage(err, 'Failed to load draft orders.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(cursors[pageIndex], appliedSearch);
  }, [load, cursors, pageIndex, appliedSearch]);

  const runSearch = () => {
    setCursors([null]);
    setPageIndex(0);
    setAppliedSearch(search.trim());
  };

  const goNext = () => {
    if (!hasNext || !nextCursor) return;
    setCursors((prev) => [...prev.slice(0, pageIndex + 1), nextCursor]);
    setPageIndex((i) => i + 1);
  };

  const goPrev = () => setPageIndex((i) => Math.max(0, i - 1));

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/draft-orders/${deleteTarget.id}`);
      toast.success(`Deleted ${deleteTarget.name || 'draft order'}`);
      setDeleteTarget(null);
      load(cursors[pageIndex], appliedSearch);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to delete the draft order.'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Page
      title="Draft orders"
      primaryAction={{ content: 'Create order', onAction: () => navigate('/draft-orders/new') }}
    >
      <BlockStack gap="400">
        {error && <Banner tone="critical">{error}</Banner>}

        <Card padding="0">
          <Box padding="300" borderBlockEndWidth="025" borderColor="border">
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              <div style={{ flex: 1 }}>
                <TextField
                  label="Search draft orders"
                  labelHidden
                  autoComplete="off"
                  prefix={<SearchIcon width={16} />}
                  placeholder="Search by draft number, customer or email"
                  value={search}
                  onChange={setSearch}
                  onClearButtonClick={() => setSearch('')}
                  clearButton
                />
              </div>
              <Button onClick={runSearch}>Search</Button>
            </InlineStack>
          </Box>

          {!loading && !error && drafts.length === 0 ? (
            <EmptyState
              heading={appliedSearch ? 'No draft orders match your search' : 'No draft orders yet'}
              action={{ content: 'Create order', onAction: () => navigate('/draft-orders/new') }}
              image=""
            >
              <p>Draft orders you create here appear in Shopify too.</p>
            </EmptyState>
          ) : (
            <IndexTable
              resourceName={{ singular: 'draft order', plural: 'draft orders' }}
              itemCount={drafts.length}
              selectable={false}
              loading={loading}
              headings={[
                { title: 'Draft order' },
                { title: 'Updated' },
                { title: 'Customer' },
                { title: 'Status' },
                { title: 'Total', alignment: 'end' },
                { title: '', alignment: 'end' },
              ]}
              pagination={{
                hasNext,
                hasPrevious: pageIndex > 0,
                onNext: goNext,
                onPrevious: goPrev,
              }}
            >
              {drafts.map((d, index) => (
                <IndexTable.Row
                  id={String(d.id)}
                  key={d.id}
                  position={index}
                  onClick={() => navigate(`/draft-orders/${d.id}`)}
                >
                  <IndexTable.Cell>
                    <Text as="span" fontWeight="semibold">{d.name || `#${d.id}`}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>{dateLabel(d.updatedAt || d.createdAt)}</IndexTable.Cell>
                  <IndexTable.Cell>{d.customer?.name || d.email || '—'}</IndexTable.Cell>
                  <IndexTable.Cell>
                    <InlineStack gap="100">
                      {statusBadge(d.status)}
                      {d.order?.name && <Badge>{d.order.name}</Badge>}
                    </InlineStack>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Text as="span" alignment="end">{money(d.total)}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    {d.status !== 'COMPLETED' && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <Button
                          icon={DeleteIcon}
                          variant="tertiary"
                          tone="critical"
                          accessibilityLabel={`Delete ${d.name || 'draft order'}`}
                          onClick={() => setDeleteTarget(d)}
                        />
                      </div>
                    )}
                  </IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          )}
        </Card>
      </BlockStack>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete draft order"
        message={`Delete ${deleteTarget?.name || 'this draft order'}? This also removes it from Shopify and can't be undone.`}
        confirmLabel="Delete"
        destructive
        loading={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </Page>
  );
}
