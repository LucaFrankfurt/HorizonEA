import { ApiError } from "./errors";

/** Reads a request body of at most `limit` bytes. A longer one is refused before it is read, or as soon as it gets too long. */
export async function readBytes(req: Request, limit: number, tooLarge: string): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers.get("content-length")) > limit) throw new ApiError(413, tooLarge);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader?.cancel();
      throw new ApiError(413, tooLarge);
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}
