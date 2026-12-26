import { redirect } from "next/navigation";
import { SETTINGS_TABS } from "@/components/settings/tabs";

export default function SettingsPage() {
  redirect(SETTINGS_TABS[0].href);
}
