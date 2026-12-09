import { createContext, useContext, useEffect, useState } from 'react';
import type { Capability } from './roles';
import { isMultiTenantRole, isStoreLockedRole } from './roles';

type User = {
	_id?: string;
	name?: string;
	email?: string;
	role?: string;
	storeId?: string;
	// Returned by /users/me and login; the server owns the role -> capability table.
	permissions?: string[];
} | null;

type AuthContextType = {
	user: User;
	setUser: (u: User) => void;
	selectedTenantId: string | null;
	setSelectedTenantId: (id: string | null) => void;
	/** Whether the signed-in user's role has this capability. */
	can: (capability: Capability) => boolean;
	/** Locked to a single store (all brand roles and legacy super_admin / refund_agent). */
	isStoreLocked: boolean;
	/** Can pick any store, or all of them. */
	isMultiTenant: boolean;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
	const [user, setUser] = useState<User>(null);
	const [selectedTenantId, setSelectedTenantIdState] = useState<string | null>(null);

	// Initialize tenant from localStorage to keep axios in sync on reloads
	useEffect(() => {
		const saved = localStorage.getItem('tenantId');
		if (saved) setSelectedTenantIdState(saved);
	}, []);

	const setSelectedTenantId = (id: string | null) => {
		setSelectedTenantIdState(id);
		if (id) localStorage.setItem('tenantId', id);
		else localStorage.removeItem('tenantId');
	};

	const can = (capability: Capability) => !!user?.permissions?.includes(capability);
	const isStoreLocked = isStoreLockedRole(user?.role);
	const isMultiTenant = isMultiTenantRole(user?.role);

	return (
		<AuthContext.Provider
			value={{ user, setUser, selectedTenantId, setSelectedTenantId, can, isStoreLocked, isMultiTenant }}
		>
			{children}
		</AuthContext.Provider>
	);
}

export function useAuth() {
	const ctx = useContext(AuthContext);
	if (!ctx) throw new Error('useAuth must be used within AuthProvider');
	return ctx;
}

