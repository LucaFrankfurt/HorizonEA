import { createHmac } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { addressGuard, connectionProblem } from "./address-guard";

const TIMEOUT_MS = 10_000;

const guard = addressGuard("WEBHOOK_ALLOW_PRIVATE", "receivers");
export const urlProblem = guard.urlProblem;

/** HMAC-SHA256 over timestamp and body, so that neither can be changed and an old request cannot be replayed as a new one. */
export const signature = (secret: string, timestamp: number, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

/** Posts a signed event. Resolves when the receiver answers with 2xx, otherwise rejects with a message for the admin. */
export async function postEvent(target: { url: string; secret: string; id: string; event: string; body: string }): Promise<void> {
  const problem = urlProblem(target.url);
  if (problem) throw new Error(problem);
  const url = new URL(target.url);
  const timestamp = Math.floor(Date.now() / 1000);
  await new Promise<void>((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "POST",
        agent: false, // no shared connections and no proxy: the address check has to see the receiver itself
        lookup: guard.lookup(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(target.body),
          "User-Agent": "HorizonEA-Webhook",
          "X-Horizon-Event": target.event,
          "X-Horizon-Delivery": target.id,
          "X-Horizon-Timestamp": timestamp,
          "X-Horizon-Signature": signature(target.secret, timestamp, target.body),
        },
      },
      (response) => {
        response.on("error", () => {}).resume(); // the body does not matter
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve();
        const location = status >= 300 && status < 400 ? response.headers.location : undefined;
        reject(new Error(location ? `HTTP ${status}: redirects are not followed. The receiver points to ${location.slice(0, 200)}` : `HTTP ${status}`));
      },
    );
    request.on("error", (error) => reject(new Error(connectionProblem(error, TIMEOUT_MS))));
    request.end(target.body);
  });
}
