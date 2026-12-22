import { useState } from 'react';
import { BrowserRouter, Link, NavLink, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Icon } from '@shopify/polaris';
import { ChartVerticalIcon, ClipboardChecklistIcon, MenuIcon, OrderDraftIcon, PersonIcon, ReturnIcon, SettingsIcon, StoreIcon, XIcon } from '@shopify/polaris-icons';
import Login from './pages/Login';
import AgentDashboard from './pages/AgentDashboard';
import ProtectedRoute from './auth/ProtectedRoute';
import { AuthProvider, useAuth } from './auth/AuthContext';
import type { Capability } from './auth/roles';
import TenantSelector from './components/TenantSelector';
import AdminRoute from './auth/AdminRoute';
import AdminRules from './pages/AdminRules';
import AdminTenants from './pages/AdminTenants';
import AdminUsers from './pages/AdminUsers';
import AdminActivity from './pages/AdminActivity';
import AdminMaintenance from './pages/AdminMaintenance';
import DraftOrders from './pages/DraftOrders';
import DraftOrderEditor from './pages/DraftOrderEditor';
import UserMenu from './components/UserMenu';
import { AgentSearchProvider } from './agent/AgentSearchContext';

const navigation = [
  { to: '/agent', label: 'Refunds', icon: ReturnIcon },
  { to: '/draft-orders', label: 'Draft orders', icon: OrderDraftIcon, capability: 'draftOrders' },
  { to: '/admin/activity', label: 'Activity', icon: ChartVerticalIcon, capability: 'viewActivity' },
  { to: '/admin/rules', label: 'Rules', icon: ClipboardChecklistIcon, capability: 'manageRules' },
  { to: '/admin/users', label: 'Users', icon: PersonIcon, capability: 'manageUsers' },
  { to: '/admin/tenants', label: 'Tenants', icon: StoreIcon, capability: 'manageTenants' },
  { to: '/admin/maintenance', label: 'Maintenance', icon: SettingsIcon, capability: 'maintenance' },
] satisfies Array<{ to: string; label: string; icon: typeof ReturnIcon; capability?: Capability }>;

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AgentSearchProvider>
          <AppContent />
        </AgentSearchProvider>
      </BrowserRouter>
    </AuthProvider>
  );
}

function AppContent() {
  const { pathname } = useLocation();
  const { can, user, isMultiTenant, specificTenantId } = useAuth();
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const menuOpen = menuPath === pathname;
  const isLogin = pathname === '/login';

  return (
    <div className={isLogin ? 'portal portal--login' : 'portal'}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="portal-header">
        <div className="portal-header-start">
          {!isLogin && (
            <button
              className="portal-menu-button"
              type="button"
              aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={menuOpen}
              aria-controls="portal-navigation"
              onClick={() => setMenuPath(menuOpen ? null : pathname)}
            >
              <Icon source={menuOpen ? XIcon : MenuIcon} />
            </button>
          )}
          {!isLogin && user && isMultiTenant && <TenantSelector />}
        </div>
        <div className="portal-header-end">
          {!isLogin && <UserMenu />}
          <div className="portal-logo"><img src="/brand-logo.jpg" alt="Techit" /></div>
        </div>
      </header>

      {!isLogin && (
        <aside className={`portal-sidebar${menuOpen ? ' portal-sidebar--open' : ''}`}>
          <Link to="/agent" className="portal-home" onClick={() => setMenuPath(null)}>
            <span className="portal-home-icon">
              <img src="/Lime%20Refund%20Return%20Icon.png" alt="" width="36" height="36" />
            </span>
            <span>Refunds Portal</span>
          </Link>
          <nav id="portal-navigation" aria-label="Main navigation" className="portal-navigation">
            {navigation.filter((item) => !item.capability || can(item.capability)).map(({ to, label, icon }) => (
              <NavLink key={to} to={to} onClick={() => setMenuPath(null)}>
                <Icon source={icon} />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </aside>
      )}

      <main id="main-content" className="portal-main" tabIndex={-1}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/agent" element={<ProtectedRoute><AgentDashboard key={specificTenantId} /></ProtectedRoute>} />
          <Route path="/admin/rules" element={<ProtectedRoute><AdminRoute requires="manageRules"><AdminRules /></AdminRoute></ProtectedRoute>} />
          <Route path="/admin/tenants" element={<ProtectedRoute><AdminRoute requires="manageTenants"><AdminTenants /></AdminRoute></ProtectedRoute>} />
          <Route path="/admin/users" element={<ProtectedRoute><AdminRoute requires="manageUsers"><AdminUsers /></AdminRoute></ProtectedRoute>} />
          <Route path="/admin/activity" element={<ProtectedRoute><AdminRoute requires="viewActivity"><AdminActivity /></AdminRoute></ProtectedRoute>} />
          <Route path="/admin/maintenance" element={<ProtectedRoute><AdminRoute requires="maintenance"><AdminMaintenance /></AdminRoute></ProtectedRoute>} />
          <Route path="/draft-orders" element={<ProtectedRoute><AdminRoute requires="draftOrders"><DraftOrders /></AdminRoute></ProtectedRoute>} />
          <Route path="/draft-orders/new" element={<ProtectedRoute><AdminRoute requires="draftOrders"><DraftOrderEditor key="new" /></AdminRoute></ProtectedRoute>} />
          <Route path="/draft-orders/:id" element={<ProtectedRoute><AdminRoute requires="draftOrders"><DraftOrderEditor /></AdminRoute></ProtectedRoute>} />
          <Route path="/" element={<Navigate to="/agent" replace />} />
        </Routes>
      </main>
    </div>
  );
}
