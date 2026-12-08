// Generates a VAPID key pair (P-256) for Web Push. Nothing is written to disk.
// `npm run setup` stores the pair directly as Worker secrets; run this file only to set the keys by hand.
// Store the private key only via `wrangler secret put` / your password manager; never commit it or paste it into chat.
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

/** @returns {Promise<{ publicKey: string, privateKey: string }>} base64url raw public key, base64url private scalar */
export async function generateVapidKeys() {
  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey)));
  const privateKey = (await webcrypto.subtle.exportKey("jwk", pair.privateKey)).d;
  return { publicKey, privateKey };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { publicKey, privateKey } = await generateVapidKeys();
  console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
  console.log("VAPID_SUBJECT=mailto:you@example.com   # set your own contact address");
}
