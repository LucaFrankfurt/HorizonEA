import { EmptyState, PageHeader, SubNav } from "@/components/layout/page-header";
import { hasRole, type Principal } from "@/lib/auth/principal";
import { SETTINGS_TABS } from "./tabs";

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
        <SubNav items={SETTINGS_TABS.filter((item) => hasRole(principal, item.role))} active={tab} />
      </PageHeader>
      {allowed ? children : <EmptyState title="Only admins can open this page" description={`You are signed in as ${principal.name} with the role "${principal.role}".`} />}
    </>
  );
}
