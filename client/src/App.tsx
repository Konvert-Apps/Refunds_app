import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Login from './pages/Login';
import AgentDashboard from './pages/AgentDashboard';
import ProtectedRoute from './auth/ProtectedRoute';
import { AuthProvider, useAuth } from './auth/AuthContext';
import TenantSelector from './components/TenantSelector';
import AdminRoute from './auth/AdminRoute';
import AdminRules from './pages/AdminRules';
import AdminTenants from './pages/AdminTenants';
import AdminUsers from './pages/AdminUsers';
import AdminActivity from './pages/AdminActivity';
import AdminMaintenance from './pages/AdminMaintenance';
import DraftOrders from './pages/DraftOrders';
import DraftOrderEditor from './pages/DraftOrderEditor';
import { Link as RouterLink } from 'react-router-dom';
import UserMenu from './components/UserMenu';
import { Box, InlineStack, Text } from '@shopify/polaris';
import { motion, AnimatePresence } from 'framer-motion';
import { PageTransition } from './components/PageTransition';
import { AgentSearchProvider } from './agent/AgentSearchContext';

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
  const location = useLocation();
  return (
    <>
      <style>{`
        .Polaris-Card {
          transition: transform 0.2s ease, box-shadow 0.2s ease !important;
        }
        .Polaris-Card:hover {
          transform: translateY(-2px);
          box-shadow: var(--p-shadow-300) !important;
        }
        .Polaris-Button {
          transition: transform 0.1s ease !important;
        }
        .Polaris-Button:active {
          transform: scale(0.98);
        }
      `}</style>
      
      {/* Header bar structure */}
      <Box 
        paddingInline="600" 
        borderBlockEndWidth="100" 
        borderColor="border" 
        background="bg-surface"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: '64px' }}>
          <Box>
            <Text as="h2" variant="headingLg" fontWeight="semibold">
              Refunds Portal
            </Text>
          </Box>
          
          <NavLinks />
          
          <HeaderRight />
        </div>
      </Box>

      {/* Main Content Area */}
      <Box paddingBlock="600" paddingInline="600" background="bg-surface-secondary" minHeight="calc(100vh - 65px)">
        <AnimatePresence mode="wait">
          <Routes location={location} key={location.pathname}>
            <Route path="/login" element={<PageTransition><Login /></PageTransition>} />
            <Route path="/agent" element={<ProtectedRoute><PageTransition><AgentDashboard /></PageTransition></ProtectedRoute>} />
            <Route path="/admin/rules" element={<ProtectedRoute><AdminRoute requires="manageRules"><PageTransition><AdminRules /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/admin/tenants" element={<ProtectedRoute><AdminRoute requires="manageTenants"><PageTransition><AdminTenants /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/admin/users" element={<ProtectedRoute><AdminRoute requires="manageUsers"><PageTransition><AdminUsers /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/admin/activity" element={<ProtectedRoute><AdminRoute requires="viewActivity"><PageTransition><AdminActivity /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/admin/maintenance" element={<ProtectedRoute><AdminRoute requires="maintenance"><PageTransition><AdminMaintenance /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/draft-orders" element={<ProtectedRoute><AdminRoute requires="draftOrders"><PageTransition><DraftOrders /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/draft-orders/new" element={<ProtectedRoute><AdminRoute requires="draftOrders"><PageTransition><DraftOrderEditor /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/draft-orders/:id" element={<ProtectedRoute><AdminRoute requires="draftOrders"><PageTransition><DraftOrderEditor /></PageTransition></AdminRoute></ProtectedRoute>} />
            <Route path="/" element={<Navigate to="/agent" replace />} />
          </Routes>
        </AnimatePresence>
      </Box>
    </>
  );
}

function HeaderRight() {
  const { user, isMultiTenant } = useAuth();
  return (
    <InlineStack gap="500" align="center" blockAlign="center">
      {user && isMultiTenant && (
        <TenantSelector />
      )}
      <UserMenu />
    </InlineStack>
  );
}

function NavLinks() {
  const { can } = useAuth();
  const { pathname } = useLocation();

  // Each tab shows only when the user's role has the matching capability.
  const items: Array<{ to: string; label: string; show: boolean }> = [
    { to: '/agent', label: 'Agent', show: true },
    { to: '/draft-orders', label: 'Draft orders', show: can('draftOrders') },
    { to: '/admin/rules', label: 'Rules', show: can('manageRules') },
    { to: '/admin/tenants', label: 'Tenants', show: can('manageTenants') },
    { to: '/admin/users', label: 'Users', show: can('manageUsers') },
    { to: '/admin/activity', label: 'Activity', show: can('viewActivity') },
    { to: '/admin/maintenance', label: 'Maintenance', show: can('maintenance') },
  ];

  return (
    <InlineStack gap="600" align="center" blockAlign="stretch" wrap={false}>
      {items.filter(i => i.show).map((item) => {
        const active = pathname === item.to || pathname.startsWith(item.to + '/');
        return (
          <div key={item.to} style={{ position: 'relative', display: 'flex', alignItems: 'center', height: '64px', padding: '0 4px' }}>
            <RouterLink 
              to={item.to} 
              style={{
                textDecoration: 'none',
                color: active ? 'var(--p-color-text)' : 'var(--p-color-text-subdued)',
                fontWeight: active ? '600' : '500',
                fontSize: '15px',
                transition: 'color 0.2s ease',
              }}
            >
              {item.label}
            </RouterLink>
            {active && (
              <motion.div 
                layoutId="nav-underline"
                style={{ 
                  position: 'absolute', 
                  bottom: 0, 
                  left: 0, 
                  right: 0, 
                  height: '3px', 
                  backgroundColor: '#008060', 
                  borderTopLeftRadius: '3px', 
                  borderTopRightRadius: '3px' 
                }} 
              />
            )}
          </div>
        );
      })}
    </InlineStack>
  );
}
