import { TriangleAlert } from "lucide-react";
import type { ConnectionView } from "@/lib/connections/store";

export function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div role="note" className="flex gap-2.5 rounded-md border border-warning/50 bg-warning/10 px-3 py-2.5 text-sm">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-serious)" }} />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </div>
  );
}

/** What went wrong the last time. `limit` is for lists of connections, where the details are one click away. */
export function Problems({ connection, limit = Infinity }: { connection: ConnectionView; limit?: number }) {
  const { problems, lastReadAt, lastStartedAt } = connection;
  if (!problems.length) return null;
  const failed = lastStartedAt && (!lastReadAt || lastReadAt < lastStartedAt);
  return (
    <Notice title={failed ? "The last read failed" : "Not everything worked"}>
      <ul className="mt-1 flex flex-col gap-1 text-muted-foreground">
        {problems.slice(0, limit).map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
        {problems.length > limit && <li>and {problems.length - limit} more</li>}
      </ul>
    </Notice>
  );
}
