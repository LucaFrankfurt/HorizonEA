/** Small fetch wrapper for the REST API used by client components. */
export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
    public issues?: Record<string, string>,
    /** The stored record when it was changed by someone else (status 412). */
    public current?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown, options: { revision?: number } = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      // Refused with 412 when the record has changed since it was loaded.
      ...(options.revision !== undefined ? { "If-Match": `"${options.revision}"` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issues = data?.issues as Record<string, string> | undefined;
    const detail = issues ? Object.values(issues)[0] : undefined;
    throw new RequestError(data?.error && detail ? `${data.error}: ${detail}` : (data?.error ?? `Request failed (${res.status})`), res.status, issues, data?.current);
  }
  return data as T;
}
