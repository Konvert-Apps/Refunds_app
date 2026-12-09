import { useEffect, useState } from 'react';
import { Box, CircularProgress } from '@mui/material';
import api, { setTenantHeader } from '../apiClient';
import { useAuth } from './AuthContext';
import { isStoreLockedRole } from './roles';

export default function ProtectedRoute({ children }: { children: React.ReactNode }) {
	const { user, setUser } = useAuth();
	const [loading, setLoading] = useState(!user);

	useEffect(() => {
		let mounted = true;
		if (!user) {
			api.get('/users/me')
								.then((res) => {
					if (!mounted) return;
										const me = res.data?.data?.data || null;
										setUser(me);
											// Store-locked roles are bound to their own store in the client header
											// (this also replaces a stale id left in localStorage by an earlier session).
											const role = me?.role || (Array.isArray(me?.roles) ? me.roles[0] : null);
											if (isStoreLockedRole(role) && me?.storeId) {
												setTenantHeader(String(me.storeId?._id || me.storeId));
											}
				})
				.catch(() => {})
				.finally(() => { if (mounted) setLoading(false); });
		} else {
			setLoading(false);
		}
		return () => { mounted = false; };
	}, [user, setUser]);

	if (loading) {
		return (
			<Box display="flex" alignItems="center" justifyContent="center" minHeight={200}>
				<CircularProgress />
			</Box>
		);
	}

	return <>{children}</>;
}

