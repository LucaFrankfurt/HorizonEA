"use client";

import { createContext, useContext } from "react";
import { ROLES, type Role } from "@/lib/domain";

/** Nobody signed in has no role, so a page without the provider shows no controls either. */
const RoleContext = createContext<Role | null>(null);

export function RoleProvider({ role, children }: { role: Role | null; children: React.ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

/** Whether to show a control that needs at least this role. The server checks it again in any case. */
export function useHasRole(minimum: Role): boolean {
  const role = useContext(RoleContext);
  return role !== null && ROLES.indexOf(role) >= ROLES.indexOf(minimum);
}
