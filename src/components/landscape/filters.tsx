export type Switch = [label: string, value: boolean, set: (value: boolean) => void];

/** The checkboxes above the map. */
export const Switches = ({ items }: { items: Switch[] }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    {items.map(([label, value, set]) => (
      <label key={label} className="flex items-center gap-1.5">
        <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={value} onChange={(e) => set(e.target.checked)} />
        {label}
      </label>
    ))}
  </div>
);
