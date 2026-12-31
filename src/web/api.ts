export type Role = 'PURCHASE_MANAGER' | 'MANAGER' | 'ADMIN' | 'OWNER';

export const ROLE_LABEL: Record<Role, string> = {
  PURCHASE_MANAGER: 'Purchase Manager',
  MANAGER: 'Manager',
  ADMIN: 'Admin',
  OWNER: 'Owner',
};

/** Only Owner is offered in the portal. */
export const SWITCH_ROLES: Role[] = ['OWNER'];
export const isApprover = (r: Role) => r === 'OWNER';

const ROLE_KEY = 'erp.role';

/** Admin is PIN-protected: the server gives a session token after the PIN is checked (kept only for this browser tab session). */
const ADMIN_TOKEN_KEY = 'erp.adminToken';
export const getAdminToken = () => sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
export const setAdminToken = (t: string | null) => (t ? sessionStorage.setItem(ADMIN_TOKEN_KEY, t) : sessionStorage.removeItem(ADMIN_TOKEN_KEY));
/** Roles that sign in with their own PIN. Owner has full access (everything every role can do). */
export const PIN_ROLES: Role[] = ['OWNER'];
export const needsPin = (r: Role) => r === 'OWNER';
/** Signed in as Owner (may add / remove stock and access everything). */
export const isAdmin = () => isOwner();
/** Owner signed in with the Owner PIN – full access. */
export const isOwner = () => !!getAdminToken();

export const getUserToken = () => '';
export const setUserToken = (_t: string | null) => {};

/** What the signed-in person may open, from /api/auth/status */
export type StaffUser = { id: number; name: string; username: string; role: Role; tabs: string[]; active: boolean; created_by: string | null; created_at: string; updated_at: string | null; last_login_at: string | null };
export type AuthStatus = { logins_in_use: boolean; user: StaffUser | null; tabs: Array<{ id: string; label: string; sub: string }> };

/** Add the Owner sign-in to a download link (a plain link cannot send headers) */
export function withAuth(url: string): string {
  const t = getAdminToken();
  if (!t) return url;
  return `${url}${url.includes('?') ? '&' : '?'}at=${t}`;
}

const nameKey = (r: Role) => (r === 'PURCHASE_MANAGER' ? 'erp.purchaseManagerName' : `erp.name.${r}`);

/** Always Owner portal. */
export function getRole(): Role {
  return 'OWNER';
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
      ...(getAdminToken() ? { 'X-Admin-Token': getAdminToken() } : {}),
      ...(opts?.headers || {}),
    },
  });
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new Error(`The ERP API returned a non-JSON response for ${url}. Check the Vercel API routing and backend deployment.`);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `Request failed (${res.status})`);
  return data;
}
