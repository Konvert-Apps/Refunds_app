import { createContext, useContext, useState } from 'react';
import { setTenantHeader } from '../apiClient';
import type { Capability } from './roles';
import { isMultiTenantRole, isStoreLockedRole } from './roles';

export const SELECT_TENANT_MESSAGE = 'Select a tenant from the Shop dropdown to continue.';

type User = {
	_id?: string;
	name?: string;
	email?: string;
	role?: string;
	storeId?: string | { _id: string };
	// Returned by /users/me and login; the server owns the role -> capability table.
	permissions?: string[];
} | null;

type AuthContextType = {
	user: User;
	setUser: (u: User) => void;
	selectedTenantId: string | null;
	specificTenantId: string | null;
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
	const [selectedTenantId, setSelectedTenantIdState] = useState(() => localStorage.getItem('tenantId'));

	const setSelectedTenantId = (id: string | null) => {
		setTenantHeader(id);
		setSelectedTenantIdState(id);
	};

	const can = (capability: Capability) => !!user?.permissions?.includes(capability);
	const isStoreLocked = isStoreLockedRole(user?.role);
	const isMultiTenant = isMultiTenantRole(user?.role);
	const storeId = user?.storeId;
	const specificTenantId = isStoreLocked
		? (typeof storeId === 'string' ? storeId : storeId?._id) || null
		: isMultiTenant && selectedTenantId?.toUpperCase() !== 'ALL' ? selectedTenantId : null;

	return (
		<AuthContext.Provider
			value={{ user, setUser, selectedTenantId, specificTenantId, setSelectedTenantId, can, isStoreLocked, isMultiTenant }}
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

