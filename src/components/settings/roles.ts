import type { Option } from "@/components/forms/entity-form";

export const ROLE_OPTIONS: Option[] = [
  { value: "viewer", label: "Viewer – reads everything" },
  { value: "editor", label: "Editor – also changes records and imports" },
  { value: "admin", label: "Admin – also replaces or resets all data, manages users and tokens" },
];
