"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";

/** The library's light colours are too pale to read well (below 4.5:1). */
const READABLE = {
  "--success-text": "hsl(140 100% 20%)",
  "--info-text": "hsl(210 92% 35%)",
  "--warning-text": "hsl(31 92% 28%)",
  "--error-text": "hsl(360 100% 36%)",
} as React.CSSProperties;

export function Toaster() {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  return <Sonner style={dark ? undefined : READABLE} theme={dark ? "dark" : "light"} richColors closeButton position="bottom-right" />;
}
