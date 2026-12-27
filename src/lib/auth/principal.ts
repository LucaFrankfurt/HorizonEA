import { ApiError } from "../api/errors";
import { ROLES, type Role } from "../domain";

/** Whoever performs a request. Recorded in the change history. */
export interface Principal {
  /** User or token id; null for the shared login, an open instance and the system. */
  id: string | null;
  name: string;
  role: Role;
  source: "ui" | "api" | "mcp" | "import" | "connection" | "system";
}

export const SYSTEM: Principal = { id: null, name: "System", role: "admin", source: "system" };

export const hasRole = (principal: Principal, minimum: Role) => ROLES.indexOf(principal.role) >= ROLES.indexOf(minimum);

export function assertRole(principal: Principal, minimum: Role): Principal {
  if (!hasRole(principal, minimum)) throw new ApiError(403, `This needs the role "${minimum}"; you have "${principal.role}"`);
  return principal;
}
