/**
 * Role-Based Access Control (RBAC) permission definitions, badge metadata, and audit hashing.
 * Centralizes which operations each staff role (Cashier through Super Admin) can perform
 * and provides visual styling metadata for role badges across the POS UI.
 */
import { UserRole } from '../types';

/** Granular capability identifiers checked before allowing sensitive POS operations. */
export type Permission =
  | 'CAN_POS_SALE'
  | 'CAN_RECEIVE_GOODS'
  | 'CAN_CYCLE_COUNT'
  | 'CAN_REFUND'
  | 'CAN_TRANSFER_STOCK'
  | 'CAN_CREATE_PO'
  | 'CAN_CANCEL_PO'
  | 'CAN_MANAGE_SUPPLIERS'
  | 'CAN_MANAGE_PRODUCTS'
  | 'CAN_MANAGE_CATEGORIES'
  | 'CAN_APPLY_DISCOUNT'
  | 'CAN_VIEW_INVENTORY'
  | 'CAN_VIEW_REPORTS'
  | 'CAN_VIEW_AUDIT_LOG'
  | 'CAN_MANAGE_STAFF'
  | 'CAN_SYSTEM_CONFIG'
  | 'CAN_BACKUP_RESTORE'
  | 'CAN_FACTORY_RESET'
  | 'CAN_MANAGE_ADMINS';

/** Master matrix mapping every staff role to its authorized set of POS permissions. */
export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  Cashier: [
    'CAN_POS_SALE',
    'CAN_BACKUP_RESTORE',
  ],
  Supervisor: [
    'CAN_POS_SALE',
    'CAN_RECEIVE_GOODS',
    'CAN_CYCLE_COUNT',
    'CAN_VIEW_INVENTORY',
    'CAN_MANAGE_CATEGORIES',
    'CAN_BACKUP_RESTORE',
  ],
  Manager: [
    'CAN_POS_SALE',
    'CAN_RECEIVE_GOODS',
    'CAN_CYCLE_COUNT',
    'CAN_REFUND',
    'CAN_VIEW_INVENTORY',
    'CAN_MANAGE_PRODUCTS',
    'CAN_MANAGE_CATEGORIES',
    'CAN_APPLY_DISCOUNT',
    'CAN_CREATE_PO',
    'CAN_CANCEL_PO',
    'CAN_TRANSFER_STOCK',
    'CAN_MANAGE_SUPPLIERS',
    'CAN_VIEW_REPORTS',
    'CAN_VIEW_AUDIT_LOG',
    'CAN_BACKUP_RESTORE',
  ],
  Admin: [
    'CAN_POS_SALE',
    'CAN_RECEIVE_GOODS',
    'CAN_CYCLE_COUNT',
    'CAN_REFUND',
    'CAN_VIEW_INVENTORY',
    'CAN_MANAGE_PRODUCTS',
    'CAN_MANAGE_CATEGORIES',
    'CAN_APPLY_DISCOUNT',
    'CAN_CREATE_PO',
    'CAN_CANCEL_PO',
    'CAN_TRANSFER_STOCK',
    'CAN_MANAGE_SUPPLIERS',
    'CAN_VIEW_REPORTS',
    'CAN_VIEW_AUDIT_LOG',
    'CAN_MANAGE_STAFF',
    'CAN_SYSTEM_CONFIG',
    'CAN_BACKUP_RESTORE',
  ],
  'Super Admin': [
    'CAN_VIEW_REPORTS',
    'CAN_VIEW_AUDIT_LOG',
    'CAN_MANAGE_STAFF',
    'CAN_SYSTEM_CONFIG',
    'CAN_BACKUP_RESTORE',
    'CAN_FACTORY_RESET',
    'CAN_MANAGE_ADMINS',
    'CAN_VIEW_INVENTORY',
    'CAN_MANAGE_CATEGORIES',
  ],
};

/**
 * Checks whether a given staff role includes a specific RBAC permission.
 */
export const hasRolePermission = (role: UserRole, permission: Permission): boolean => {
  const permissions = ROLE_PERMISSIONS[role] || [];
  return permissions.includes(permission);
};

/** Visual badge styling and scope summary metadata for each staff role in headers and cards. */
export const ROLE_BADGES: Record<UserRole, { label: string; bg: string; text: string; border: string; desc: string }> = {
  Cashier: {
    label: 'Cashier',
    bg: 'bg-blue-500/10',
    text: 'text-blue-400',
    border: 'border-blue-500/30',
    desc: 'POS sales only',
  },
  Supervisor: {
    label: 'Supervisor',
    bg: 'bg-amber-500/10',
    text: 'text-amber-400',
    border: 'border-amber-500/30',
    desc: 'Receive goods, cycle counts, refunds',
  },
  Manager: {
    label: 'Manager',
    bg: 'bg-purple-500/10',
    text: 'text-purple-400',
    border: 'border-purple-500/30',
    desc: 'Purchase orders, transfers, reports',
  },
  Admin: {
    label: 'Admin',
    bg: 'bg-emerald-500/10',
    text: 'text-emerald-400',
    border: 'border-emerald-500/30',
    desc: 'System operations & standard administration',
  },
  'Super Admin': {
    label: 'Super Admin',
    bg: 'bg-gradient-to-r from-violet-500/20 to-indigo-500/20',
    text: 'text-violet-300',
    border: 'border-violet-500/40',
    desc: 'Root authority & exclusive factory reset',
  },
};

/**
 * Generates a simulated cryptographic hash for tamper-evident immutable audit logs
 */
export function generateAuditHash(previousHash: string, entryData: Record<string, any>): string {
  const rawString = `${previousHash}_${JSON.stringify(entryData)}`;
  let hash = 0;
  for (let i = 0; i < rawString.length; i++) {
    const char = rawString.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(16).padStart(8, '0') + Date.now().toString(16).slice(-6);
}
