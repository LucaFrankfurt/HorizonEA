import { EmptyState, PageHeader } from "@/components/layout/page-header";
import { hasRole, type Principal } from "@/lib/auth/principal";
import { SettingsNav } from "./settings-nav";

/** Frame of the settings pages for admins. Everybody else reads why the page is empty instead of an error. */
export function AdminPage({
  principal,
  tab,
  description,
  actions,
  children,
}: {
  principal: Principal;
  /** Address of the settings tab. */
  tab: string;
  description: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const allowed = hasRole(principal, "admin");
  return (
    <>
      <PageHeader title="Settings" description={allowed ? description : undefined} actions={allowed && actions}>
        <SettingsNav principal={principal} active={tab} />
      </PageHeader>
      {allowed ? children : <EmptyState title="Only admins can open this page" description={`You are signed in as ${principal.name} with the role "${principal.role}".`} />}
    </>
  );
}
