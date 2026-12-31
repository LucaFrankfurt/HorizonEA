import { DELTA_COLOR, DELTA_SIGN } from "@/components/landscape/colors";
import { DELTA_META } from "@/lib/delta";

/** What the colours and signs in the pictures mean in the delta view. */
export const ChangeLegend = () => (
  <ul aria-label="Changes" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
    {(["new", "removed", "unchanged"] as const).map((status) => (
      <li key={status} className="flex items-center gap-1.5">
        <span aria-hidden className="w-5 border-t-2" style={{ borderColor: DELTA_COLOR[status], borderStyle: status === "removed" ? "dashed" : "solid" }} />
        {DELTA_SIGN[status]}
        {DELTA_META[status].label}: {DELTA_META[status].description.toLowerCase()}
      </li>
    ))}
  </ul>
);
