import { SubNav } from "@/components/layout/page-header";
import { hasRole, type Principal } from "@/lib/auth/principal";
import { SETTINGS_TABS } from "./tabs";

/** The settings tabs this person may open. They scroll sideways on a phone. */
export const SettingsNav = ({ principal, active }: { principal: Principal; active: string }) => (
  <div className="overflow-x-auto whitespace-nowrap scrollbar-thin">
    <SubNav items={SETTINGS_TABS.filter((tab) => hasRole(principal, tab.role))} active={active} />
  </div>
);
