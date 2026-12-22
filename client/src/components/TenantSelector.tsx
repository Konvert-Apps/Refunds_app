import { useEffect, useMemo, useState } from 'react';
import { Text } from '@shopify/polaris';
import { CustomSelect } from './CustomSelect';
import api from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { isMultiTenantRole } from '../auth/roles';

interface Tenant { _id: string; name: string; shopDomain?: string }
interface TenantListResponse { data: { data: Tenant[] }; results?: number }

export default function TenantSelector() {
  const { user, selectedTenantId, setSelectedTenantId } = useAuth();
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [loading, setLoading] = useState(false);

  const isAdmin = useMemo(() => {
    // Only roles that can switch stores get the selector.
    return isMultiTenantRole(user?.role);
  }, [user]);

  useEffect(() => {
    let mounted = true;
    async function load() {
      if (!isAdmin) return;
      setLoading(true);
      try {
        const res = await api.get<TenantListResponse>('/tenants', { params: { limit: 200, fields: 'name,shopDomain' } });
        if (!mounted) return;
        setTenants(res.data?.data?.data || []);
      } catch {
        // Leave the list unknown (null) so a failed load never resets the saved shop.
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [isAdmin]);

  // A saved shop that is no longer in the list (brand deactivated, or ids remapped to
  // the pipeline's tenants) would 404 every request, so fall back to "All tenants".
  useEffect(() => {
    if (!tenants || !selectedTenantId || selectedTenantId.toUpperCase() === 'ALL') return;
    if (!tenants.some((t) => t._id === selectedTenantId)) setSelectedTenantId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenants, selectedTenantId]);

  if (!isAdmin) return null;

  const options = [
    { label: 'All tenants', value: 'ALL' },
    ...(tenants || []).map(t => ({
      label: t.name,
      value: t._id,
    }))
  ];

  return (
    <div className="portal-tenant-wrap">
      <span className="portal-tenant-label">
        <Text as="span" variant="bodyMd" fontWeight="semibold" tone="subdued">Shop</Text>
      </span>
      <div className="portal-tenant">
        <CustomSelect
          accessibleLabel="Shop"
          options={options}
          onChange={(value) => setSelectedTenantId(value === 'ALL' ? null : value)}
          value={selectedTenantId || 'ALL'}
          disabled={loading}
          placeholder="Select shop"
        />
      </div>
    </div>
  );
}

