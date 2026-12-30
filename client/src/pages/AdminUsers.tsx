import { useEffect, useRef, useState } from 'react';
import { Box, Card, Text, BlockStack, InlineGrid, InlineStack, TextField, Button, Banner, IndexTable, Badge, ButtonGroup, Icon, Modal, Pagination } from '@shopify/polaris';
import { CustomSelect } from '../components/CustomSelect';
import { EditIcon, DeleteIcon, PersonIcon, PlusIcon } from '@shopify/polaris-icons';
import { isAxiosError } from 'axios';
import { toast } from 'sonner';
import api from '../apiClient';
import { useAuth } from '../auth/AuthContext';
import { isLegacyRole, roleLabel } from '../auth/roles';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeading } from '../components/PageHeading';

type Role = string;
type Tenant = { _id: string; name: string; shopDomain?: string };
type UserRow = {
  _id: string;
  name: string;
  email: string;
  phone?: string;
  role: Role;
  storeId?: Partial<Tenant>;
  canEdit: boolean;
};
type UserDetails = { name: string; email: string; phone: string; role: Role; storeId: string };

const isStoreless = (role: Role) => role === 'global_admin' || role === 'platform_admin';

export default function AdminUsers() {
  const { user, setUser, can, isStoreLocked } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; display: string } | null>(null);
  const [edit, setEdit] = useState<{ target: UserRow; details: UserDetails } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loadingTenants, setLoadingTenants] = useState<boolean>(false);
  const [audits, setAudits] = useState<any[]>([]);
  const [loadingAudits, setLoadingAudits] = useState<boolean>(false);
  const [auditPage, setAuditPage] = useState<number>(1);
  const [auditLimit] = useState<number>(10);
  const [auditTotal, setAuditTotal] = useState<number>(0);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<Role>('brand_viewer');
  const [storeId, setStoreId] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createForm = useRef<HTMLFormElement>(null);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState('');
  const [userShopFilter, setUserShopFilter] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'active' | 'inactive'>('active');
  const hasInitializedUserSearch = useRef(false);
  const suppressNextUserSearch = useRef(false);
  
  const roleOfCurrent = String((user as any)?.role || '').toLowerCase();
  const canManage = can('manageUsers');
  // Store-locked actors (brand_admin, legacy super_admin) only ever work inside their own store.
  const isSuperAdmin = isStoreLocked;
  // Same rule the server enforces: only a global admin creates admins; brand admins create brand users/viewers.
  const canAssignAdmins = roleOfCurrent === 'global_admin' || roleOfCurrent === 'platform_admin';
  const currentUserId = (user as any)?._id || '';
  const loadUsers = async (filters = {
    search: userSearch.trim(),
    role: userRoleFilter,
    storeId: userShopFilter,
    status: userStatusFilter
  }) => {
    try {
      setLoading(true);
      const res = await api.get('/users', { params: filters });
      setUsers(res.data?.data?.data || []);
    } catch { /* ignore */ } finally { setLoading(false); }
  };

  const loadTenants = async () => {
    try {
      setLoadingTenants(true);
      const res = await api.get('/tenants', { params: { limit: 200, fields: 'name,shopDomain' } });
      setTenants(res.data?.data?.data || []);
    } catch { setTenants([]); } finally { setLoadingTenants(false); }
  };

  const loadAudits = async (page?: number) => {
    if (!canManage) return;
    try {
      setLoadingAudits(true);
      const p = page ?? auditPage;
      const res = await api.get('/user-audits', { params: { page: p, limit: auditLimit, sort: '-createdAt' } });
      setAudits(res.data?.data?.data || []);
      setAuditTotal(Number(res.data?.total ?? 0));
      setAuditPage(Number(res.data?.page ?? p) || 1);
    } catch { setAudits([]); setAuditTotal(0); } finally { setLoadingAudits(false); }
  };

  useEffect(() => {
    if (canManage) {
      loadUsers();
      if (!isSuperAdmin) loadTenants();
      setAuditPage(1); loadAudits(1);
    }
  }, [canManage, isSuperAdmin]);

  useEffect(() => { if (role === 'global_admin') setStoreId(''); }, [role]);

  useEffect(() => {
    if (!canManage) return;
    if (!hasInitializedUserSearch.current) {
      hasInitializedUserSearch.current = true;
      return;
    }
    if (suppressNextUserSearch.current) {
      suppressNextUserSearch.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      loadUsers({
        search: userSearch.trim(),
        role: userRoleFilter,
        storeId: userShopFilter,
        status: userStatusFilter
      });
    }, 400);
    return () => window.clearTimeout(timer);
    // Search is intentionally the only automatic filter; the remaining filters apply on button click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userSearch, canManage]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !canManage) return;
    setCreateError(null);
    if (!name.trim() || !email || !password || !passwordConfirm) { setCreateError('Complete the required fields.'); return; }
    if (role !== 'global_admin' && !isStoreLocked && !storeId) { setCreateError('Select a shop for this role.'); return; }
    if (password !== passwordConfirm) { setCreateError('Passwords do not match.'); return; }
    
    setSubmitting(true);
    try {
      const payload: any = { name, email, phone, role, password, passwordConfirm };
      if (role !== 'global_admin') payload.storeId = isStoreLocked ? String((user as any)?.storeId?._id || (user as any)?.storeId || '') : storeId;
      
      const res = await api.post('/users', payload);
      if (res.status === 201 || res.status === 200) {
        setCreateOpen(false);
        toast.success(`User ${name} ${res.status === 200 ? 'restored' : 'created'}.`);
        setName(''); setEmail(''); setPhone(''); setStoreId(''); setPassword(''); setPasswordConfirm(''); setRole('brand_viewer');
        loadUsers(); loadAudits();
      }
    } catch (err) {
      setCreateError((isAxiosError(err) && err.response?.data?.message) || 'Failed to create user.');
    } finally {
      setSubmitting(false);
    }
  };

  const closeCreate = () => {
    if (submitting) return;
    setCreateOpen(false);
    setCreateError(null);
    setPassword('');
    setPasswordConfirm('');
  };

  const askDeleteUser = (id: string, display: string) => {
    if (!canManage || !id) return;
    setDeleteTarget({ id, display });
  };

  const openEdit = (target: UserRow) => {
    setEditError(null);
    setEdit({
      target,
      details: {
        name: target.name,
        email: target.email,
        phone: target.phone || '',
        role: target.role,
        storeId: target.storeId?._id || '',
      },
    });
  };

  const updateEdit = (patch: Partial<UserDetails>) => {
    setEdit((current) => current && { ...current, details: { ...current.details, ...patch } });
  };

  const closeEdit = () => {
    if (!savingEdit) setEdit(null);
  };

  const saveEdit = async () => {
    if (!edit || savingEdit) return;
    const { target, details } = edit;
    const name = details.name.trim();
    const email = details.email.trim();
    if (!name || !/^[^\s@]+@[^\s@]+$/.test(email)) {
      setEditError('Enter a name and a valid email address.');
      return;
    }
    if (!isStoreLocked && !isStoreless(details.role) && !details.storeId) {
      setEditError('Select a shop for this user.');
      return;
    }

    const payload: Partial<UserDetails> = { name, email, phone: details.phone.trim() };
    if (details.role !== target.role) payload.role = details.role;
    if (!isStoreLocked && !isStoreless(details.role) && details.storeId !== target.storeId?._id) {
      payload.storeId = details.storeId;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await api.patch(`/users/${target._id}`, payload);
      const updated = res.data?.data?.data;
      if (user && target._id === currentUserId && updated) {
        setUser({ ...user, name: updated.name, email: updated.email, storeId: updated.storeId });
      }
      setEdit(null);
      toast.success('User updated.');
      await loadUsers();
    } catch (err) {
      setEditError((isAxiosError(err) && err.response?.data?.message) || 'Failed to update user.');
    } finally {
      setSavingEdit(false);
    }
  };

  const onDeleteUser = async () => {
    if (!deleteTarget) return;
    const { id, display } = deleteTarget;
    setDeletingId(id); setMsg(null);
    try {
      await api.delete(`/users/${id}`);
      setMsg({ type: 'success', text: `User ${display} deleted.` }); loadUsers(); loadAudits();
    } catch { setMsg({ type: 'error', text: 'Failed to delete user' }); } finally { setDeletingId(null); setDeleteTarget(null); }
  };

  const roleOptions = [
    ...(canAssignAdmins
      ? [
          { label: 'Global Admin', value: 'global_admin' },
          { label: 'Brand Admin', value: 'brand_admin' },
        ]
      : []),
    { label: 'Brand User', value: 'brand_user' },
    { label: 'Brand Viewer', value: 'brand_viewer' },
    { label: 'Customer Support Agent', value: 'customer_support_agent' },
  ];

  const tenantOptions = tenants.map((t) => ({ label: t.name, value: t._id }));
  const editRoleOptions = edit && !roleOptions.some((option) => option.value === edit.target.role)
    ? [{ label: roleLabel(edit.target.role), value: edit.target.role }, ...roleOptions]
    : roleOptions;
  const currentEditShop = edit?.target.storeId;
  const editTenantOptions = currentEditShop?._id && !tenantOptions.some((option) => option.value === currentEditShop._id)
    ? [{ label: currentEditShop.name || currentEditShop._id, value: currentEditShop._id }, ...tenantOptions]
    : tenantOptions;
  const userRoleFilterOptions = [
    { label: 'All roles', value: '' },
    { label: 'Global Admin', value: 'global_admin' },
    { label: 'Brand Admin', value: 'brand_admin' },
    { label: 'Brand User', value: 'brand_user' },
    { label: 'Brand Viewer', value: 'brand_viewer' },
    { label: 'Customer Support Agent', value: 'customer_support_agent' },
    { label: 'Platform Admin (legacy)', value: 'platform_admin' },
    { label: 'Super Admin (legacy)', value: 'super_admin' },
    { label: 'User Admin (legacy)', value: 'user_admin' },
    { label: 'Refund Agent (legacy)', value: 'refund_agent' },
  ];
  const userStatusFilterOptions = [
    { label: 'Active users', value: 'active' },
    { label: 'Inactive users', value: 'inactive' }
  ];

  const applyUserFilters = () => loadUsers();
  const clearUserFilters = () => {
    suppressNextUserSearch.current = true;
    setUserSearch('');
    setUserRoleFilter('');
    setUserShopFilter('');
    setUserStatusFilter('active');
    loadUsers({ search: '', role: '', storeId: '', status: 'active' });
  };

  return (
    <Box>
      <PageHeading
        title="Users"
        description="Manage account details, roles, and shop access."
        action={<Button variant="primary" icon={PlusIcon} onClick={() => setCreateOpen(true)} disabled={!canManage}>Create user</Button>}
      />
      <BlockStack gap="500">
        {msg && <Banner tone={msg.type === 'error' ? 'critical' : 'success'}>{msg.text}</Banner>}
        <Card padding="0">
          <Box padding="400" borderBlockEndWidth="025" borderColor="border">
            <BlockStack gap="300">
              <InlineStack gap="200" blockAlign="center">
                <Text as="h2" variant="headingMd">User directory</Text>
                <Badge>{loading ? 'Loading' : String(users.length)}</Badge>
              </InlineStack>
              <div className="directory-filters">
                <TextField
                  label="Search users"
                  labelHidden
                  placeholder="Search name or email"
                  value={userSearch}
                  onChange={setUserSearch}
                  autoComplete="off"
                  clearButton
                  onClearButtonClick={() => setUserSearch('')}
                />
                <CustomSelect options={userRoleFilterOptions} value={userRoleFilter} onChange={setUserRoleFilter} />
                {!isStoreLocked && (
                  <CustomSelect
                    options={[{ label: 'All shops', value: '' }, ...tenantOptions]}
                    value={userShopFilter}
                    onChange={setUserShopFilter}
                    disabled={loadingTenants}
                  />
                )}
                <CustomSelect options={userStatusFilterOptions} value={userStatusFilter} onChange={(value) => setUserStatusFilter(value as 'active' | 'inactive')} />
              </div>
              <InlineStack gap="200">
                <Button onClick={applyUserFilters} loading={loading}>Apply filters</Button>
                <Button variant="tertiary" onClick={clearUserFilters} disabled={loading}>Clear</Button>
              </InlineStack>
            </BlockStack>
          </Box>

          <div className="user-directory">
            {!users.length && !loading && (
              <div className="portal-empty"><Text as="h3" variant="headingMd">No users match these filters</Text></div>
            )}
            {users.map((user) => {
              const id = user._id;
              const display = user.name || user.email || id;
              return (
                <div key={id} className="user-row">
                  <div className="user-identity">
                    <span className="user-avatar"><Icon source={PersonIcon} /></span>
                    <div>
                      <Text as="p" fontWeight="semibold">{user.name}</Text>
                      <Text as="p" variant="bodySm" tone="subdued">{user.email}</Text>
                    </div>
                  </div>
                  <div className="user-row-role">
                    <InlineStack gap="100" blockAlign="center">
                      <Text as="p">{roleLabel(user.role).replace(' (legacy)', '')}</Text>
                      {isLegacyRole(user.role) && <Badge tone="attention">Legacy</Badge>}
                    </InlineStack>
                    <Text as="p" variant="bodySm" tone="subdued">{user.storeId?.name || (isStoreless(user.role) ? 'All shops' : 'No shop assigned')}</Text>
                  </div>
                  <ButtonGroup>
                    <Button icon={EditIcon} variant="tertiary" accessibilityLabel={`Edit ${display}`} onClick={() => openEdit(user)} disabled={!user.canEdit} />
                    <Button icon={DeleteIcon} variant="tertiary" accessibilityLabel={`Deactivate ${display}`} onClick={() => askDeleteUser(id, display)} disabled={id === currentUserId || !canManage || !user.canEdit} loading={deletingId === id} />
                  </ButtonGroup>
                </div>
              );
            })}
          </div>
        </Card>

          {/* Audit Logs */}
          <Card padding="0">
            <Box padding="400" borderBlockEndWidth="025" borderColor="border">
              <InlineStack align="space-between" blockAlign="center" gap="200">
                <Text as="h2" variant="headingMd">Audit log</Text>
                <Pagination
                  hasPrevious={!loadingAudits && auditPage > 1}
                  hasNext={!loadingAudits && auditPage * auditLimit < auditTotal}
                  onPrevious={() => loadAudits(auditPage - 1)}
                  onNext={() => loadAudits(auditPage + 1)}
                  label={`Page ${auditPage} of ${Math.max(1, Math.ceil(auditTotal / auditLimit))}`}
                />
              </InlineStack>
            </Box>

             <IndexTable
               resourceName={{ singular: 'audit', plural: 'audits' }}
               itemCount={audits.length}
               headings={[
                 { title: 'Subject' },
                 { title: 'Action' },
                 { title: 'Shop' },
                 { title: 'Date' },
                 { title: 'Info' }
               ]}
               selectable={false}
               loading={loadingAudits}
             >
              {audits.map((a: any, idx: number) => (
                <IndexTable.Row id={a._id} key={a._id} position={idx}>
                  <IndexTable.Cell>
                    <Text as="span" fontWeight="semibold">
                      {a.meta?.orderName ? a.meta.orderName : String(a.action).startsWith('DRAFT_ORDER_')
                        ? (a.meta?.draftOrderName || (a.meta?.draftOrderId ? `Draft ${a.meta.draftOrderId}` : 'Draft order'))
                        : a.action === 'ACTIVITY_EXPORTED'
                          ? `Activity CSV (${a.meta?.rowCount ?? 0} rows)`
                          : (a.targetUser?.name || 'User')}
                    </Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Badge tone={/CREATED$/.test(a.action) ? 'success' : /DELETED$/.test(a.action) ? 'critical' : 'attention'}>
                      {String(a.action).replace('USER_', '').replace('DRAFT_ORDER_', 'DRAFT ').replace(/_/g, ' ')}
                    </Badge>
                  </IndexTable.Cell>
                  <IndexTable.Cell>{a.tenant?.name || '—'}</IndexTable.Cell>
                  <IndexTable.Cell>{new Date(a.createdAt).toLocaleDateString()}</IndexTable.Cell>
                  <IndexTable.Cell>{a.actor?.name || '—'}</IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          </Card>
        </BlockStack>


      <Modal
        open={createOpen}
        onClose={closeCreate}
        title="Create user"
        primaryAction={{ content: 'Create user', onAction: () => createForm.current?.requestSubmit(), loading: submitting }}
        secondaryActions={[{ content: 'Cancel', onAction: closeCreate, disabled: submitting }]}
      >
        <Modal.Section>
          <form ref={createForm} onSubmit={onSubmit}>
            <BlockStack gap="400">
              {createError && <Banner tone="critical">{createError}</Banner>}
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="400">
                <TextField label="Name" value={name} onChange={setName} autoComplete="off" requiredIndicator />
                <TextField label="Email" type="email" value={email} onChange={setEmail} autoComplete="off" requiredIndicator />
                <TextField label="Phone" type="tel" value={phone} onChange={setPhone} autoComplete="off" />
                <CustomSelect label="Role" options={roleOptions} value={role} onChange={setRole} />
              </InlineGrid>
              {!isStoreless(role) && !isStoreLocked && (
                <CustomSelect label="Shop" options={tenantOptions} value={storeId} onChange={setStoreId} placeholder="Select shop" disabled={loadingTenants} />
              )}
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="400">
                <TextField label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" requiredIndicator />
                <TextField label="Confirm password" type="password" value={passwordConfirm} onChange={setPasswordConfirm} autoComplete="new-password" requiredIndicator />
              </InlineGrid>
              <button type="submit" hidden>Submit</button>
            </BlockStack>
          </form>
        </Modal.Section>
      </Modal>

      <Modal
        open={!!edit}
        onClose={closeEdit}
        title="Edit user"
        primaryAction={{ content: 'Save changes', onAction: saveEdit, loading: savingEdit }}
        secondaryActions={[{ content: 'Cancel', onAction: closeEdit, disabled: savingEdit }]}
      >
        {edit && (
          <Modal.Section>
            <BlockStack gap="400">
              {editError && <Banner tone="critical">{editError}</Banner>}
              <TextField label="Name" value={edit.details.name} onChange={(name) => updateEdit({ name })} autoComplete="off" disabled={savingEdit} />
              <TextField label="Email" type="email" value={edit.details.email} onChange={(email) => updateEdit({ email })} autoComplete="off" disabled={savingEdit} />
              <TextField label="Phone" type="tel" value={edit.details.phone} onChange={(phone) => updateEdit({ phone })} autoComplete="off" disabled={savingEdit} />
              <CustomSelect
                label="Role"
                options={editRoleOptions}
                value={edit.details.role}
                onChange={(role) => updateEdit({ role })}
                disabled={savingEdit || edit.target._id === currentUserId}
              />
              {!isStoreLocked && !isStoreless(edit.details.role) && (
                <CustomSelect
                  label="Shop"
                  options={editTenantOptions}
                  value={edit.details.storeId}
                  onChange={(storeId) => updateEdit({ storeId })}
                  placeholder="Select shop"
                  disabled={savingEdit || loadingTenants}
                />
              )}
            </BlockStack>
          </Modal.Section>
        )}
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete user"
        message={`Delete user ${deleteTarget?.display ?? ''}? This will deactivate their account.`}
        confirmLabel="Delete"
        destructive
        loading={!!deletingId}
        onConfirm={onDeleteUser}
        onCancel={() => setDeleteTarget(null)}
      />
    </Box>
  );
}
