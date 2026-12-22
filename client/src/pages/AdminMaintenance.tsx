import { useEffect, useMemo, useState } from 'react';
import { Box, Card, Text, BlockStack, InlineGrid, InlineStack, TextField, Button, Banner } from '@shopify/polaris';
import api from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeading } from '../components/PageHeading';

export default function AdminMaintenance() {
  const { can } = useAuth();
  const isPlatformAdmin = can('maintenance');

  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loadingRefund, setLoadingRefund] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success'|'error'|'warning', text: string }|null>(null);
  const [pending, setPending] = useState<{ run: () => Promise<void>, label: string }|null>(null);

  useEffect(() => {
    if (!isPlatformAdmin) {
      setMsg({ type: 'warning', text: 'Only global admins can access maintenance tools.' });
    }
  }, [isPlatformAdmin]);

  const commonParams = useMemo(() => {
    const p: any = {};
    if (from) p.from = from;
    if (to) p.to = to;
    return p;
  }, [from, to]);

  async function deleteAudits() {
    setMsg(null);
    setLoadingAudit(true);
    try {
      const res = await api.delete('/user-audits', { params: commonParams });
      const n = res.data?.deletedCount ?? 0;
      setMsg({ type: 'success', text: `Deleted ${n} user audit logs.` });
    } catch (e: any) {
      setMsg({ type: 'error', text: e?.response?.data?.error || 'Failed to delete user audit logs' });
    } finally {
      setLoadingAudit(false);
    }
  }

  async function deleteRefunds() {
    setMsg(null);
    setLoadingRefund(true);
    try {
      const params = { ...commonParams } as any;
      if (phone.trim()) params.phone = phone.trim();
      const res = await api.delete('/refund-stats', { params });
      const n = res.data?.deletedCount ?? 0;
      setMsg({ type: 'success', text: `Deleted ${n} refund logs.` });
    } catch (e: any) {
      setMsg({ type: 'error', text: e?.response?.data?.error || 'Failed to delete refund logs' });
    } finally {
      setLoadingRefund(false);
    }
  }

  // Deletions here are irreversible, so they always go through our own
  // confirmation modal rather than the browser's native confirm dialog.
  function confirmAnd(fn: () => Promise<void>, label: string) {
    setPending({ run: fn, label });
  }

  function runPending() {
    if (!pending) return;
    const { run } = pending;
    setPending(null);
    run();
  }

  return (
    <Box>
      <PageHeading title="Maintenance" description="Remove audit or refund logs by shop and date range." />

      {msg && (
        <Box paddingBlockEnd="400">
          <Banner tone={msg.type === 'error' ? 'critical' : msg.type === 'warning' ? 'warning' : 'success'} onDismiss={() => setMsg(null)}>
            {msg.text}
          </Banner>
        </Box>
      )}

      <BlockStack gap="400">
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">Date range</Text>
            <Text as="p" tone="subdued">These dates apply to both types of logs. Choose the shop in the header.</Text>
            <InlineStack gap="300">
              <TextField label="From" type="date" value={from} onChange={setFrom} autoComplete="off" />
              <TextField label="To" type="date" value={to} onChange={setTo} autoComplete="off" />
            </InlineStack>
          </BlockStack>
        </Card>
        <InlineGrid columns={{ xs: 1, md: 2 }} gap="400" alignItems="start">
        <Card>
          <BlockStack gap="400">
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">User audit logs</Text>
              <Text as="p" tone="subdued">Permanently remove matching account and administrative activity records.</Text>
            </BlockStack>
            
            <InlineStack gap="300" blockAlign="end" wrap>
              <Button tone="critical" disabled={!isPlatformAdmin || loadingAudit} loading={loadingAudit} onClick={() => confirmAnd(deleteAudits, 'user audit logs')}>
                Delete audit logs
              </Button>
            </InlineStack>

          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="400">
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">Refund logs</Text>
              <Text as="p" tone="subdued">Permanently remove matching refund activity records.</Text>
            </BlockStack>
            
            <InlineStack gap="300" blockAlign="end" wrap>
              <Box minWidth="140px">
                <TextField label="Customer phone (optional)" type="tel" value={phone} onChange={setPhone} autoComplete="off" />
              </Box>
              <Button tone="critical" disabled={!isPlatformAdmin || loadingRefund} loading={loadingRefund} onClick={() => confirmAnd(deleteRefunds, 'refund logs')}>
                Delete refund logs
              </Button>
            </InlineStack>

            <Text as="p" variant="bodySm" tone="subdued">
              Phone supports +91 and leading zeros. Leave phone blank to delete by date only.
            </Text>
          </BlockStack>
        </Card>
        </InlineGrid>
      </BlockStack>

      <ConfirmDialog
        open={!!pending}
        title="Delete logs"
        message={`Are you sure you want to delete ${pending?.label ?? 'these logs'}? This action cannot be undone.`}
        confirmLabel="Delete"
        destructive
        onConfirm={runPending}
        onCancel={() => setPending(null)}
      />
    </Box>
  );
}
