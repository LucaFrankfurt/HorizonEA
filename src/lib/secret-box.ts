import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ApiError } from "./api/errors";

/**
 * Encrypts access data of other systems before it is stored, so that a copy of
 * the database alone does not open them. The key comes from ENCRYPTION_KEY.
 */
const VERSION = "v1";
const MIN_KEY_LENGTH = 16;

const keyText = () => process.env.ENCRYPTION_KEY?.trim() || undefined;

/** Why nothing can be encrypted right now; undefined when everything is in order. */
export function encryptionProblem(): string | undefined {
  const text = keyText();
  if (!text) return "Set ENCRYPTION_KEY to a long random text and restart the app, so that access tokens can be stored encrypted";
  if (text.length < MIN_KEY_LENGTH) return `ENCRYPTION_KEY needs at least ${MIN_KEY_LENGTH} characters`;
}

function key(): Buffer {
  const problem = encryptionProblem();
  if (problem) throw new ApiError(503, problem);
  return createHash("sha256").update(`horizon-ea:connections:${keyText()}`).digest();
}

/** `context` binds the text to its place: moved to another record it cannot be decrypted. */
export function seal(text: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [VERSION, ...[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url"))].join(".");
}

export function unseal(sealed: string, context: string): string {
  const [version, iv, tag, data] = sealed.split(".");
  const secret = key();
  try {
    if (version !== VERSION) throw new Error("unknown version");
    const decipher = createDecipheriv("aes-256-gcm", secret, Buffer.from(iv, "base64url"), { authTagLength: 16 }).setAAD(Buffer.from(context)).setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new ApiError(409, "The stored access token cannot be read any more, probably because ENCRYPTION_KEY has changed. Enter the token again");
  }
}
