export type Role = 'PURCHASE_MANAGER' | 'MANAGER' | 'ADMIN' | 'OWNER';

export const ROLE_LABEL: Record<Role, string> = {
  PURCHASE_MANAGER: 'Purchase Manager',
  MANAGER: 'Manager',
  ADMIN: 'Admin',
  OWNER: 'Owner',
};

/** Roles offered in the top-bar switcher, and the ones that can approve vendor requests. */
export const SWITCH_ROLES: Role[] = ['PURCHASE_MANAGER', 'MANAGER', 'OWNER', 'ADMIN'];
export const isApprover = (r: Role) => r === 'OWNER' || r === 'MANAGER' || r === 'ADMIN';

const ROLE_KEY = 'erp.role';

/** Admin is PIN-protected: the server gives a session token after the PIN is checked (kept only for this browser tab session). */
const ADMIN_TOKEN_KEY = 'erp.adminToken';
export const getAdminToken = () => sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
export const setAdminToken = (t: string | null) => (t ? sessionStorage.setItem(ADMIN_TOKEN_KEY, t) : sessionStorage.removeItem(ADMIN_TOKEN_KEY));
/** True only when working as Admin AND signed in with the Admin PIN. */
export const isAdmin = () => getRole() === 'ADMIN' && !!getAdminToken();
const nameKey = (r: Role) => (r === 'PURCHASE_MANAGER' ? 'erp.purchaseManagerName' : `erp.name.${r}`);

/** Role chosen in the top bar (Purchase Manager by default). No login yet – this is who the screen acts as. */
export function getRole(): Role {
  const r = localStorage.getItem(ROLE_KEY) as Role | null;
  return r && r in ROLE_LABEL ? r : 'PURCHASE_MANAGER';
}
export function getRoleName(r: Role = getRole()): string {
  return (localStorage.getItem(nameKey(r)) || '').trim();
}
export function setRoleUser(r: Role, name: string) {
  localStorage.setItem(ROLE_KEY, r);
  localStorage.setItem(nameKey(r), name.trim());
}

/**
 * This screen is the Purchase portal: every action here is done as the Purchase Manager.
 * Approvals belong to the separate Manager / Admin portal (to be connected later).
 * NOTE: there is no login yet – the name is only recorded on the request, it is not a password-protected identity.
 */
const NAME_KEY = 'erp.purchaseManagerName';

export function getPmName(): string {
  return (localStorage.getItem(NAME_KEY) || '').trim();
}

export function setPmName(name: string) {
  localStorage.setItem(NAME_KEY, name.trim());
}

export async function api<T = any>(url: string, opts?: RequestInit): Promise<T> {
  const role = getRole();
  const name = getRoleName(role);
  const res = await fetch(url, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(name.length >= 2 ? { 'X-User-Role': role, 'X-User-Name': encodeURIComponent(name) } : {}),
      ...(role === 'ADMIN' && getAdminToken() ? { 'X-Admin-Token': getAdminToken() } : {}),
      ...(opts?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Request failed (${res.status})`);
  return data;
}
