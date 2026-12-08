/**
 * Read-only agent-wallet lookup for web chat (GET /api/credits/agent-wallet).
 *
 * The same Arbitrum One read the desktop app does (factory + session
 * module + cap-token balance), run server-side against the public RPC.
 * No session is needed — a wallet address is public — and nothing is
 * signed, sent, or stored. A POLYDASH balance is not readable here:
 * POLYDASH lives on Robinhood Chain, not Arbitrum, so it is never
 * shown and never guessed.
 */

import { createPublicClient, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, type Address } from "viem";
import { arbitrum } from "viem/chains";

export const DEFAULT_ARBITRUM_RPC = "https://arb1.arbitrum.io/rpc";
export const AGENT_WALLET_FACTORY = "0x50658989D62971F121B24626384BDFcbEAa72C3a";
export const AGENT_WALLET_SESSION = "0x92F77eD424Fa6f3b6300E5B949780CC72589B06a";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

const factoryAbi = parseAbi([
  "function isPolypadWallet(address safe) view returns (bool)",
  "function capToken() view returns (address)",
]);

const sessionAbi = parseAbi([
  "function agentKeyOf(address safe) view returns (address)",
  "function frozen(address safe) view returns (bool)",
  "function isKeyActive(address safe, address key) view returns (bool)",
  "function getPolicy(address safe, address key) view returns (address key, uint256 expiry, uint8 startHour, uint8 endHour, bool exists)",
  "function getTokenCaps(address safe, address key, address token) view returns (uint256 daily)",
  "function getSpent(address safe, address key, address token) view returns (uint256 dailySpent, uint256 day)",
]);

const erc20Abi = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

export interface AgentWalletRead {
  address: Address;
  /** ETH balance, in ETH. */
  ethBalance: string;
  /** Cap-token (USDG) balance in dollars, or null when it could not be read. */
  capTokenBalance: string | null;
  capToken: Address;
  isPolypadWallet: boolean;
  frozen: boolean | null;
  /** Daily limit in dollars, or null when the wallet has no policy. */
  dailyCap: string | null;
  /** Spent so far today in dollars, or null when the wallet has no policy. */
  dailySpent: string | null;
}

/**
 * The chain calls the read needs, as named methods so tests can stand
 * a fake in for the live client — no live chain is ever touched in tests.
 */
export interface AgentWalletDeps {
  getBalance(address: Address): Promise<bigint>;
  isPolypadWallet(address: Address): Promise<boolean>;
  capToken(): Promise<Address>;
  balanceOf(token: Address, account: Address): Promise<bigint>;
  agentKeyOf(safe: Address): Promise<Address>;
  frozen(safe: Address): Promise<boolean>;
  isKeyActive(safe: Address, key: Address): Promise<boolean>;
  getPolicy(safe: Address, key: Address): Promise<readonly [Address, bigint, number, number, boolean]>;
  getTokenCaps(safe: Address, key: Address, token: Address): Promise<bigint>;
  getSpent(safe: Address, key: Address, token: Address): Promise<readonly [bigint, bigint]>;
}

export function liveAgentWalletDeps(rpcUrl = DEFAULT_ARBITRUM_RPC): AgentWalletDeps {
  const client = createPublicClient({ chain: arbitrum, transport: http(rpcUrl) });
  const factory = getAddress(AGENT_WALLET_FACTORY);
  const session = getAddress(AGENT_WALLET_SESSION);
  return {
    getBalance: (address) => client.getBalance({ address }),
    isPolypadWallet: (address) =>
      client.readContract({ address: factory, abi: factoryAbi, functionName: "isPolypadWallet", args: [address] }),
    capToken: () => client.readContract({ address: factory, abi: factoryAbi, functionName: "capToken" }),
    balanceOf: (token, account) =>
      client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    agentKeyOf: (safe) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "agentKeyOf", args: [safe] }),
    frozen: (safe) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "frozen", args: [safe] }),
    isKeyActive: (safe, key) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "isKeyActive", args: [safe, key] }),
    getPolicy: (safe, key) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "getPolicy", args: [safe, key] }),
    getTokenCaps: (safe, key, token) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "getTokenCaps", args: [safe, key, token] }),
    getSpent: (safe, key, token) =>
      client.readContract({ address: session, abi: sessionAbi, functionName: "getSpent", args: [safe, key, token] }),
  };
}

export async function readAgentWallet(address: string, deps: AgentWalletDeps): Promise<AgentWalletRead> {
  if (!isAddress(address)) throw new Error("Send a valid wallet address.");
  const wallet = getAddress(address);
  const [balance, isPolypadWallet, capToken] = await Promise.all([
    deps.getBalance(wallet),
    deps.isPolypadWallet(wallet),
    deps.capToken(),
  ]);

  let capTokenBalance: string | null = null;
  try {
    capTokenBalance = formatUnits(await deps.balanceOf(capToken, wallet), 6);
  } catch {
    capTokenBalance = null;
  }

  let frozen: boolean | null = null;
  let dailyCap: string | null = null;
  let dailySpent: string | null = null;
  try {
    const key = await deps.agentKeyOf(wallet);
    frozen = await deps.frozen(wallet);
    if (key !== ZERO_ADDRESS) {
      const policy = await deps.getPolicy(wallet, key);
      if (policy[4]) {
        await deps.isKeyActive(wallet, key);
        const caps = await deps.getTokenCaps(wallet, key, capToken);
        const spent = await deps.getSpent(wallet, key, capToken);
        dailyCap = formatUnits(caps, 6);
        dailySpent = formatUnits(spent[0], 6);
      }
    }
  } catch {
    // A wallet that is not a session wallet has no policy; the balances
    // above still stand.
  }

  return {
    address: wallet,
    ethBalance: formatEther(balance),
    capTokenBalance,
    capToken,
    isPolypadWallet,
    frozen,
    dailyCap,
    dailySpent,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** GET /api/credits/agent-wallet?address=0x… — plain-language errors, never a stack trace. */
export async function agentWalletGET(request: Request, makeDeps: () => AgentWalletDeps = liveAgentWalletDeps): Promise<Response> {
  const address = new URL(request.url).searchParams.get("address") ?? "";
  if (!isAddress(address)) return json({ error: "Send a valid wallet address." }, 400);
  try {
    const read = await readAgentWallet(address, makeDeps());
    return json({ ok: true, ...read });
  } catch {
    return json({ error: "Couldn't read the wallet right now. Try again in a moment." }, 502);
  }
}
