/**
 * Wallet linking for Polyagent credits v1.
 *
 * A wallet links only with a one-time personal_sign signature over a
 * server nonce (same idea as Polypad's nonce flow). Pasting an address is
 * not a link. The Privy embedded wallet auto-links when Privy reports it
 * for the signed-in user (see lib/credits/privy.ts).
 */

import { randomBytes } from "node:crypto";
import { isAddress, verifyMessage } from "viem";
import type { AccountStore } from "../account-store.ts";
import { bearerSession } from "../account.ts";

export const WALLET_NONCE_TTL_MS = 15 * 60 * 1000;

export function walletNonceMessage(nonce: string): string {
  return `Link this wallet to Polyagent.\n\nNonce: ${nonce}\n\nThis signature only proves you control the wallet. It does not move funds.`;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function walletNonce(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const body = await readJson(request);
  const address = typeof body.address === "string" ? body.address.toLowerCase() : "";
  if (!isAddress(address)) return json({ error: "Send a valid wallet address." }, 400);
  const nonce = randomBytes(16).toString("hex");
  await store.putWalletNonce(address, nonce, now + WALLET_NONCE_TTL_MS);
  return json({ ok: true, address, nonce, message: walletNonceMessage(nonce) });
}

export async function walletLink(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const body = await readJson(request);
  const address = typeof body.address === "string" ? body.address.toLowerCase() : "";
  const signature = typeof body.signature === "string" ? body.signature : "";
  if (!isAddress(address) || !signature) return json({ error: "Send the wallet address and its signature." }, 400);
  const nonce = await store.takeWalletNonce(address, now);
  if (!nonce) return json({ error: "That link request expired. Ask for a new nonce." }, 400);
  let valid: boolean;
  try {
    valid = await verifyMessage({
      address: address as `0x${string}`,
      message: walletNonceMessage(nonce),
      signature: signature as `0x${string}`,
    });
  } catch {
    return json({ error: "That signature did not verify." }, 401);
  }
  if (!valid) return json({ error: "That signature is for a different wallet." }, 401);
  const linked = await store.linkWallet(session.userId, address, now);
  if (!linked) return json({ error: "That wallet is already linked to another account." }, 409);
  return json({ ok: true, address });
}

export async function listWallets(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const wallets = await store.getWallets(session.userId);
  return json({ ok: true, wallets });
}
