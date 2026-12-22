import { useEffect, useState } from 'react';
import { Banner, Card, IndexTable, Text } from '@shopify/polaris';
import type { AxiosError } from 'axios';
import api from '../apiClient';
import { PageHeading } from '../components/PageHeading';

type Tenant = {
  _id: string;
  name: string;
  shopDomain?: string;
  apiVersion?: string;
  currency?: string;
  timezone?: string;
};

export default function AdminTenants() {
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    api
      .get<{ data: { data: Tenant[] } }>('/tenants', { params: { limit: 500 } })
      .then((res) => mounted && setTenants(res.data?.data?.data || []))
      .catch((e: AxiosError<{ error?: string }>) => {
        if (!mounted) return;
        setTenants([]);
        setError(e.response?.data?.error || 'Failed to load tenants');
      });
    return () => { mounted = false; };
  }, []);

  return (
    <div className="page-form">
      <PageHeading title="Tenants" description="Active brands, managed in the pipeline. This list is read-only." />
      <Card padding="0">
        {error && <Banner tone="critical">{error}</Banner>}
        <IndexTable
          resourceName={{ singular: 'tenant', plural: 'tenants' }}
          itemCount={tenants?.length || 0}
          loading={tenants === null}
          selectable={false}
          headings={[
            { title: 'Brand' },
            { title: 'Shop domain' },
            { title: 'API version' },
            { title: 'Currency' },
            { title: 'Time zone' },
          ]}
        >
          {(tenants || []).map((t, i) => (
            <IndexTable.Row id={t._id} key={t._id} position={i}>
              <IndexTable.Cell><Text as="span" fontWeight="semibold">{t.name}</Text></IndexTable.Cell>
              <IndexTable.Cell>{t.shopDomain ? `${t.shopDomain}.myshopify.com` : '—'}</IndexTable.Cell>
              <IndexTable.Cell>{t.apiVersion || '—'}</IndexTable.Cell>
              <IndexTable.Cell>{t.currency || '—'}</IndexTable.Cell>
              <IndexTable.Cell>{t.timezone || '—'}</IndexTable.Cell>
            </IndexTable.Row>
          ))}
        </IndexTable>
        {tenants && tenants.length === 0 && !error && (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Text as="p" tone="subdued">No active brands.</Text>
          </div>
        )}
      </Card>
    </div>
  );
}
