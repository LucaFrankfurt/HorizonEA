/** Pages whose filters can be saved and shared. `mode`: the page also depends on the architecture state. */
export const VIEW_PAGES: Record<string, { mode: boolean }> = {
  "/applications": { mode: true },
  "/interfaces": { mode: true },
  "/data-objects": { mode: true },
  "/flows": { mode: true },
  "/technologies": { mode: false },
  "/technologies/timeline": { mode: false },
  "/assets": { mode: false },
  "/capabilities": { mode: true },
  "/landscape": { mode: true },
  "/transformations": { mode: false },
  "/transformations/roadmap": { mode: false },
};
