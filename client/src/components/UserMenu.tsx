import { useEffect, useState } from 'react';
import { Button, Popover, ActionList, Icon } from '@shopify/polaris';
import { ChevronDownIcon, PersonIcon } from '@shopify/polaris-icons';
import api, { setTenantHeader } from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { roleLabel } from '../auth/roles';
import { ConfirmDialog } from './ConfirmDialog';

export default function UserMenu() {
  const { user, setUser, setSelectedTenantId } = useAuth();
  const [loading, setLoading] = useState<boolean>(!user);
  const [active, setActive] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivating, setDeactivating] = useState(false);

  const toggleActive = () => setActive((prev) => !prev);

  useEffect(() => {
    let mounted = true;
    if (!user && window.location.pathname !== '/login') {
      api.get('/users/me').then((res) => {
        if (!mounted) return;
        setUser(res.data?.data?.data || null);
      }).catch(() => {
      }).finally(() => {
        if (mounted) setLoading(false);
      });
    } else {
      setLoading(false);
    }
    return () => { mounted = false; };
  }, [user, setUser]);

  const handleLogout = async () => {
    try {
      await api.get('/users/logout');
    } catch {
    } finally {
      setUser(null);
      setSelectedTenantId(null);
      setTenantHeader(null);
      window.location.href = '/login';
    }
  };

  const handleDeactivate = async () => {
    setDeactivating(true);
    try {
      const res = await api.delete('/users/deleteMe');
      if (res.status === 204) {
        setUser(null);
        setSelectedTenantId(null);
        setTenantHeader(null);
        window.location.href = '/login';
      }
    } catch {
      setUser(null);
      setSelectedTenantId(null);
      setTenantHeader(null);
      window.location.href = '/login';
    } finally {
      setDeactivating(false);
      setDeactivateOpen(false);
    }
  };

  if (loading) {
    return <Button variant="tertiary" disabled>Loading…</Button>;
  }

  if (!user) {
    return (
      <Button variant="primary" url="/login">
        Login
      </Button>
    );
  }

  const role = roleLabel(user.role);
  const accountName = user.name || role;

  const activator = (
    <button type="button" className="portal-account" aria-label={`Account menu for ${accountName}`} title={role} onClick={toggleActive}>
      <span className="portal-account-avatar"><Icon source={PersonIcon} /></span>
      <span className="portal-account-name">{accountName}</span>
      <span className="portal-account-chevron"><Icon source={ChevronDownIcon} /></span>
    </button>
  );

  const actions = [
    {
      content: 'Deactivate account',
      destructive: true,
      onAction: () => { setActive(false); setDeactivateOpen(true); },
    },
    {
      content: 'Logout',
      onAction: handleLogout,
    },
  ];

  return (
    <>
      <Popover
        active={active}
        activator={activator}
        onClose={() => setActive(false)}
        autofocusTarget="none"
      >
        <ActionList items={actions} />
      </Popover>

      <ConfirmDialog
        open={deactivateOpen}
        title="Deactivate account"
        message="Deactivate your account? This will disable access until an admin reactivates it."
        confirmLabel="Deactivate"
        destructive
        loading={deactivating}
        onConfirm={handleDeactivate}
        onCancel={() => setDeactivateOpen(false)}
      />
    </>
  );
}

