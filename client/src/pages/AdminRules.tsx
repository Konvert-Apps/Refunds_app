import { useEffect, useState } from 'react';
import { Card, Text, BlockStack, InlineGrid, InlineStack, TextField, Checkbox, Button, Banner, Divider } from '@shopify/polaris';
import { CustomSelect } from '../components/CustomSelect';
import api from '../apiClient';

import { SELECT_TENANT_MESSAGE, useAuth } from '../auth/AuthContext';
import { PageHeading } from '../components/PageHeading';

// Lightweight model matching the OpenAPI RefundRulesPayload
type Rules = {
  mode?: 'observe' | 'warn' | 'enforce';
  maxRefundPercent?: number;
  maxRefundsPerDay?: number;
  allowPaymentMethods?: string[];
  requireSupervisorAbovePercent?: number;
  bypassPercentCapForPartials?: boolean;
  refundWindowDays?: number | null;
  blockIfAlreadyRefunded?: boolean;
  maxLifetimeRefundCount?: number;
};

export default function AdminRules() {
  const { specificTenantId, isStoreLocked } = useAuth();
  return <RulesForm key={specificTenantId} hasTenant={!!specificTenantId} isStoreLocked={isStoreLocked} />;
}

function RulesForm({ hasTenant, isStoreLocked }: { hasTenant: boolean; isStoreLocked: boolean }) {
  const [draft, setDraft] = useState<Rules>({});
  const [allowText, setAllowText] = useState<string>("");
  const [loading, setLoading] = useState(hasTenant);
  const [publishing, setPublishing] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const disabled = !hasTenant || loading || publishing;

  useEffect(() => {
    if (!hasTenant) return;
    let mounted = true;
    async function load() {
      try {
        const res = await api.get('/refund-rules/active');
        if (!mounted) return;
        const data = res.data?.data?.data || res.data?.data || res.data;
        const rules = data?.rules || {};
        setDraft(rules);
        setAllowText(Array.isArray(rules.allowPaymentMethods) ? rules.allowPaymentMethods.join('\n') : '');
      } catch (e:any) {
        if (mounted) {
          setMsg({ type: 'info', text: e?.response?.data?.error || 'No active ruleset yet for this tenant.' });
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [hasTenant]);

  const update = (patch: Partial<Rules>) => setDraft((d) => ({ ...d, ...patch }));

  // Keep allowText in sync when draft changes from other sources (rare)
  useEffect(() => {
    if (Array.isArray(draft.allowPaymentMethods)) {
      setAllowText(draft.allowPaymentMethods.join('\n'));
    }
  }, [draft.allowPaymentMethods]);

  const parseAllow = (text: string): string[] =>
    text
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  async function publish() {
    if (disabled) return;
    setPublishing(true);
    setMsg(null);
    try {
      // Minimal payload; backend reads x-tenant-id header
      const rules: Rules = { ...draft, allowPaymentMethods: parseAllow(allowText) };
      await api.post('/refund-rules/publish', { rules });
      setMsg({ type: 'success', text: 'Rules published successfully.' });
    } catch (e:any) {
      setMsg({ type: 'error', text: e?.response?.data?.error || 'Failed to publish rules' });
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="page-form">
      <PageHeading title="Refund rules" description="Set refund limits and when requests need approval." />

      <Card padding="500">
          <BlockStack gap="500">
            {!hasTenant && <Banner tone="info">{isStoreLocked ? 'Your account has no assigned shop.' : SELECT_TENANT_MESSAGE}</Banner>}
            {msg && (
              <Banner tone={msg.type === 'error' ? 'critical' : msg.type === 'success' ? 'success' : 'info'}>
                {msg.text}
              </Banner>
            )}

            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">Enforcement</Text>
              <CustomSelect
                label="Mode"
                disabled={disabled}
                options={[
                  { label: 'Observe', value: 'observe' },
                  { label: 'Warn', value: 'warn' },
                  { label: 'Enforce', value: 'enforce' }
                ]}
                value={draft.mode || 'observe'}
                onChange={(v) => update({ mode: v as Rules['mode'] })}
              />
              <Text as="p" variant="bodySm" tone="subdued">Observe records decisions, Warn also returns a warning, and Enforce applies the decisions.</Text>
            </BlockStack>
            <Divider />
            <Text as="h2" variant="headingMd">Limits and approvals</Text>
            <InlineGrid columns={{ xs: 1, sm: 2, lg: 3 }} gap="400">
              <TextField
                label="Maximum refund (%)"
                disabled={disabled}
                type="number"
                value={draft.maxRefundPercent != null ? String(draft.maxRefundPercent) : ''}
                onChange={(v) => update({ maxRefundPercent: v === '' ? undefined : Number(v) })}
                autoComplete="off"
              />
              <TextField
                label="Require approval above (%)"
                disabled={disabled}
                type="number"
                value={draft.requireSupervisorAbovePercent != null ? String(draft.requireSupervisorAbovePercent) : ''}
                onChange={(v) => update({ requireSupervisorAbovePercent: v === '' ? undefined : Number(v) })}
                autoComplete="off"
              />
              <TextField
                label="Maximum refunds per day"
                disabled={disabled}
                type="number"
                value={draft.maxRefundsPerDay != null ? String(draft.maxRefundsPerDay) : ''}
                onChange={(v) => update({ maxRefundsPerDay: v === '' ? undefined : Number(v) })}
                autoComplete="off"
              />
              <TextField
                label="Refund window (days)"
                disabled={disabled}
                type="number"
                value={draft.refundWindowDays != null ? String(draft.refundWindowDays) : ''}
                onChange={(v) => update({ refundWindowDays: v === '' ? null : Number(v) })}
                autoComplete="off"
              />
              <TextField
                label="Maximum lifetime refunds"
                disabled={disabled}
                type="number"
                value={draft.maxLifetimeRefundCount != null ? String(draft.maxLifetimeRefundCount) : ''}
                onChange={(v) => update({ maxLifetimeRefundCount: v === '' ? undefined : Number(v) })}
                autoComplete="off"
              />
            </InlineGrid>

            <Divider />
            <Text as="h2" variant="headingMd">Order eligibility</Text>
            <TextField
              label="Allowed payment methods"
              disabled={disabled}
              value={allowText}
              onChange={setAllowText}
              onBlur={() => update({ allowPaymentMethods: parseAllow(allowText) })}
              multiline={3}
              helpText="Separate payment methods with a comma or a new line."
              autoComplete="off"
            />

            <InlineStack gap="500">
              <Checkbox
                label="Bypass the percentage cap for partial refunds"
                disabled={disabled}
                checked={!!draft.bypassPercentCapForPartials}
                onChange={(checked) => update({ bypassPercentCapForPartials: checked })}
              />
              <Checkbox
                label="Block orders that already have a refund"
                disabled={disabled}
                checked={!!draft.blockIfAlreadyRefunded}
                onChange={(checked) => update({ blockIfAlreadyRefunded: checked })}
              />
            </InlineStack>

            <InlineStack align="start" blockAlign="center" gap="300">
              <Button variant="primary" onClick={publish} loading={publishing} disabled={disabled}>
                Publish rules
              </Button>
            </InlineStack>
          </BlockStack>
      </Card>
    </div>
  );
}

