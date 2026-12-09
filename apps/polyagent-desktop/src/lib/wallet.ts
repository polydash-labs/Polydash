/**
 * Arbitrum One agent wallet (ERC-4337). Reads are on by default.
 * Sending is off in this build.
 */
import {
  createPublicClient,
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { arbitrum } from "viem/chains";

export const ARBITRUM_CHAIN_ID = 42161;
export const DEFAULT_ARBITRUM_RPC = "https://arb1.arbitrum.io/rpc";
export const ENTRY_POINT_V07 = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

/** Live factory and modules on Arbitrum One. Staking and launches stay on Robinhood Chain (4663). */
export const AGENT_WALLET = {
  factory: "0x50658989D62971F121B24626384BDFcbEAa72C3a",
  agent4337: "0x6b3d7D96e2ECF30bCe0fE7139c81bAb3bDaaE2D3",
  sessionKey: "0x92F77eD424Fa6f3b6300E5B949780CC72589B06a",
  paymaster: "0xA99A794f5dC091e49e6B243971d1CDaa7ae5B935",
} as const;

export const MIN_DAILY_CAP = 1_000_000n;
export const MAX_DAILY_CAP = 5_000_000_000n;

export const factoryAbi = parseAbi([
  "function isPolypadWallet(address safe) view returns (bool)",
  "function singleton() view returns (address)",
  "function module() view returns (address)",
  "function agent4337Module() view returns (address)",
  "function capToken() view returns (address)",
  "function paymaster() view returns (address)",
  "function identityURI(address safe) view returns (string)",
  "function predictWalletAddress(address owner, address backupKey, address agentKey, uint256 dailyCap, address[] allowedTargets, uint256 saltNonce) view returns (address)",
  "function createWallet(address owner, address backupKey, address agentKey, uint256 dailyCap, address[] allowedTargets, uint256 saltNonce) returns (address)",
]);

export const safeAbi = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
]);

export const sessionAbi = parseAbi([
  "function agentKeyOf(address safe) view returns (address)",
  "function frozen(address safe) view returns (bool)",
  "function isKeyActive(address safe, address key) view returns (bool)",
  "function getPolicy(address safe, address key) view returns (address key, uint256 expiry, uint8 startHour, uint8 endHour, bool exists)",
  "function getTokenCaps(address safe, address key, address token) view returns (uint256 daily)",
  "function getSpent(address safe, address key, address token) view returns (uint256 dailySpent, uint256 day)",
]);

export const erc20Abi = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

export function dailyCapFromDollars(dollars: number): bigint {
  if (!Number.isFinite(dollars) || dollars < 1 || dollars > 5000) {
    throw new Error("Daily cap must be between $1 and $5000.");
  }
  const units = BigInt(Math.round(dollars * 1_000_000));
  if (units < MIN_DAILY_CAP || units > MAX_DAILY_CAP) throw new Error("Daily cap is outside the factory range.");
  return units;
}

export function assertAddress(value: string, label: string): Address {
  const trimmed = value.trim();
  if (!isAddress(trimmed)) throw new Error(`${label} must be an 0x address.`);
  return getAddress(trimmed);
}

export interface UnsignedWalletCall {
  to: Address;
  data: Hex;
  value: bigint;
  chainId: number;
}

const WRITES_OFF = "Sending from the wallet is off in this build — wallet writes are off. Reads stay available.";

export function buildCreateWalletCall(input: {
  writesEnabled: boolean;
  owner: string;
  backupKey: string;
  agentKey: string;
  dailyCap: bigint;
  allowedTargets: string[];
  saltNonce: bigint;
}): UnsignedWalletCall {
  if (!input.writesEnabled) throw new Error(WRITES_OFF);
  const owner = assertAddress(input.owner, "Owner");
  const backupKey = assertAddress(input.backupKey, "Backup key");
  const agentKey = assertAddress(input.agentKey, "Agent key");
  if (agentKey === owner || agentKey === backupKey) throw new Error("The agent key must differ from the owner and the backup key.");
  if (input.dailyCap < MIN_DAILY_CAP || input.dailyCap > MAX_DAILY_CAP) throw new Error("Daily cap is outside $1–$5000.");
  const allowedTargets = input.allowedTargets.map((target) => assertAddress(target, "Allowed target"));
  return {
    to: getAddress(AGENT_WALLET.factory),
    data: encodeFunctionData({
      abi: factoryAbi,
      functionName: "createWallet",
      args: [owner, backupKey, agentKey, input.dailyCap, allowedTargets, input.saltNonce],
    }),
    value: 0n,
    chainId: ARBITRUM_CHAIN_ID,
  };
}

export interface WalletView {
  address: Address;
  ethBalance: string;
  ethBalanceWei: string;
  /**
   * Balance of the factory's cap token (USDG, 6 decimals) in dollars,
   * or null when the token balance could not be read. A POLYDASH
   * balance is not readable from this Arbitrum read path — POLYDASH
   * lives on Robinhood Chain — so it is never shown here.
   */
  capTokenBalance: string | null;
  isPolypadWallet: boolean;
  owners: Address[];
  threshold: string;
  agentKey: Address | null;
  frozen: boolean | null;
  policy: {
    exists: boolean;
    expiry: string;
    startHour: number;
    endHour: number;
    active: boolean;
    dailyCap: string;
    dailySpent: string;
    capToken: Address | null;
  } | null;
  identityUri: string | null;
  factory: {
    singleton: Address;
    module: Address;
    agent4337: Address;
    capToken: Address;
    paymaster: Address;
  };
  error?: string;
}

export async function readWallet(input: { address: string; rpcUrl?: string }): Promise<WalletView> {
  const address = assertAddress(input.address, "Wallet");
  const client = createPublicClient({
    chain: arbitrum,
    transport: http(input.rpcUrl?.trim() || DEFAULT_ARBITRUM_RPC),
  });
  const factory = getAddress(AGENT_WALLET.factory);
  const session = getAddress(AGENT_WALLET.sessionKey);
  const [balance, isPolypadWallet, singleton, module, agent4337, capToken, paymaster] = await Promise.all([
    client.getBalance({ address }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "isPolypadWallet", args: [address] }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "singleton" }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "module" }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "agent4337Module" }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "capToken" }),
    client.readContract({ address: factory, abi: factoryAbi, functionName: "paymaster" }),
  ]);

  let owners: Address[] = [];
  let threshold = "0";
  let identityUri: string | null = null;
  try {
    owners = [...(await client.readContract({ address, abi: safeAbi, functionName: "getOwners" }))];
    threshold = (await client.readContract({ address, abi: safeAbi, functionName: "getThreshold" })).toString();
  } catch {
    owners = [];
  }
  try {
    identityUri = await client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: "identityURI",
      args: [address],
    });
  } catch {
    identityUri = null;
  }

  let agentKey: Address | null = null;
  let frozen: boolean | null = null;
  let policy: WalletView["policy"] = null;
  let capTokenBalance: string | null = null;
  try {
    capTokenBalance = formatUnits(
      await client.readContract({ address: capToken, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
      6,
    );
  } catch {
    capTokenBalance = null;
  }
  try {
    const key = await client.readContract({ address: session, abi: sessionAbi, functionName: "agentKeyOf", args: [address] });
    agentKey = key;
    frozen = await client.readContract({ address: session, abi: sessionAbi, functionName: "frozen", args: [address] });
    if (key !== "0x0000000000000000000000000000000000000000") {
      const raw = await client.readContract({
        address: session,
        abi: sessionAbi,
        functionName: "getPolicy",
        args: [address, key],
      });
      const active = await client.readContract({
        address: session,
        abi: sessionAbi,
        functionName: "isKeyActive",
        args: [address, key],
      });
      const caps = await client.readContract({
        address: session,
        abi: sessionAbi,
        functionName: "getTokenCaps",
        args: [address, key, capToken],
      });
      const spent = await client.readContract({
        address: session,
        abi: sessionAbi,
        functionName: "getSpent",
        args: [address, key, capToken],
      });
      policy = {
        exists: raw[4],
        expiry: raw[1].toString(),
        startHour: raw[2],
        endHour: raw[3],
        active,
        dailyCap: formatUnits(caps, 6),
        dailySpent: formatUnits(spent[0], 6),
        capToken,
      };
    }
  } catch {
    policy = null;
  }

  return {
    address,
    ethBalance: formatEther(balance),
    ethBalanceWei: balance.toString(),
    capTokenBalance,
    isPolypadWallet,
    owners,
    threshold,
    agentKey: agentKey === "0x0000000000000000000000000000000000000000" ? null : agentKey,
    frozen,
    policy,
    identityUri,
    factory: { singleton, module, agent4337, capToken, paymaster },
  };
}

export async function predictWalletAddress(input: {
  owner: string;
  saltNonce: bigint;
  rpcUrl?: string;
}): Promise<Address> {
  const owner = assertAddress(input.owner, "Owner");
  const client = createPublicClient({
    chain: arbitrum,
    transport: http(input.rpcUrl?.trim() || DEFAULT_ARBITRUM_RPC),
  });
  const zero = "0x0000000000000000000000000000000000000000" as Address;
  return client.readContract({
    address: getAddress(AGENT_WALLET.factory),
    abi: factoryAbi,
    functionName: "predictWalletAddress",
    args: [owner, zero, zero, 1_000_000n, [], input.saltNonce],
  });
}
