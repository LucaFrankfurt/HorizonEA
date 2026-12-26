/** A switch is on only for "true", in any letter case; any other text turns it off. Unset or empty means `fallback`. */
export function envSwitch(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim();
  return value ? value.toLowerCase() === "true" : fallback;
}

// Both can wipe the repository. Without a setting they work only on the embedded database of a local setup.
export const demoResetAllowed = () => envSwitch("ALLOW_DEMO_RESET", !process.env.DATABASE_URL);
export const replaceImportAllowed = () => envSwitch("ALLOW_REPLACE_IMPORT", !process.env.DATABASE_URL);
