// Agent wallets — per-chain v2 deployment addresses.
//
// Pure module (no wagmi, no viem client): the per-chain factory / module /
// 4337-module / paymaster addresses and the cap token, resolved from env.
// The client hooks in lib/agent-wallet/client.ts take an optional chainId
// and read through here, so creation, listing, and cap reads work on
// Robinhood Chain today and on Arbitrum One once its Phase 6 deploy lands.
//
// Hood (4663): the Nov 22, 2026 v2 set (Sourcify exact_match). Env vars win
// when set; the constants are the fallback so the UI keeps working in any
// process that does not load .env.
// Arbitrum (42161): env vars ONLY — the v2 set deployed live Nov 30, 2026
// (Phase 6; factory 0x50658989…, module 0x92F77eD4…, 4337 0x6b3d7D96…,
// paymaster 0xA99A794f…). Until the env vars are set, every Arbitrum entry
// here is null and isFactoryV2LiveOnChain(42161) is false.

export type Addr = `0x${string}`;

export interface AgentWalletV2Deploy {
  factoryV2: Addr | null;
  moduleV2: Addr | null;
  agent4337Module: Addr | null;
  paymaster: Addr | null;
  /** The 6-decimal stablecoin the daily cap is denominated in. */
  capToken: Addr;
}

function envAddr(v: string | undefined): Addr | null {
  if (!v || v === '' || v.toLowerCase() === '0x0000000000000000000000000000000000000000') return null;
  return v as Addr;
}

/** Hood 4663 v2 deployments, Nov 22 2026 (Sourcify exact_match). Same values
 * as AGENT_WALLET_V2_HOOD in lib/agent-wallet/client.ts. */
export const AGENT_WALLET_V2_HOOD_DEPLOY: Omit<AgentWalletV2Deploy, 'capToken'> & { capToken: Addr } = {
  moduleV2: '0xB8A927dfd18D87f5a041706b14424CBBA59Db270',
  agent4337Module: '0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5',
  paymaster: '0x03db6aaf03CAb9B4DA5fc27BF3C20fAC333e86EA',
  factoryV2: '0x944E225D5f53c25aa4C019CFD9B42f0a40b9AC22',
  /** USDG on Robinhood Chain (6 decimals). */
  capToken: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
};

/** USDG on Arbitrum One (6 decimals, Paxos native). The cap token for
 * Arbitrum agent wallets once the Phase 6 factory deploys. */
export const ARBITRUM_CAP_TOKEN = '0x004B506865409877C9fA29bfb1ebA929984B9bbC' as Addr;

export const HOOD_CHAIN_ID = 4663;
export const ARBITRUM_CHAIN_ID = 42161;

/** The v2 deployment for a chain, or all-nulls when it has not deployed. */
export function agentWalletV2ForChain(chainId: number): AgentWalletV2Deploy {
  if (chainId === ARBITRUM_CHAIN_ID) {
    return {
      factoryV2: envAddr(process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_FACTORY_V2_ADDRESS),
      moduleV2: envAddr(process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_MODULE_V2_ADDRESS),
      agent4337Module: envAddr(process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_4337_MODULE_ADDRESS),
      paymaster: envAddr(process.env.NEXT_PUBLIC_ARBITRUM_AGENT_WALLET_PAYMASTER_ADDRESS),
      capToken: ARBITRUM_CAP_TOKEN,
    };
  }
  // Hood is the default for any other chain id (same as chainById).
  return {
    factoryV2: envAddr(process.env.NEXT_PUBLIC_AGENT_WALLET_FACTORY_V2_ADDRESS) ?? AGENT_WALLET_V2_HOOD_DEPLOY.factoryV2,
    moduleV2: envAddr(process.env.NEXT_PUBLIC_AGENT_WALLET_MODULE_V2_ADDRESS) ?? AGENT_WALLET_V2_HOOD_DEPLOY.moduleV2,
    agent4337Module: envAddr(process.env.NEXT_PUBLIC_AGENT_WALLET_4337_MODULE_ADDRESS) ?? AGENT_WALLET_V2_HOOD_DEPLOY.agent4337Module,
    paymaster: envAddr(process.env.NEXT_PUBLIC_AGENT_WALLET_PAYMASTER_ADDRESS) ?? AGENT_WALLET_V2_HOOD_DEPLOY.paymaster,
    capToken: AGENT_WALLET_V2_HOOD_DEPLOY.capToken,
  };
}

/** True only once the v2 factory + module exist on that chain. */
export function isFactoryV2LiveOnChain(chainId: number): boolean {
  const d = agentWalletV2ForChain(chainId);
  return !!d.factoryV2 && !!d.moduleV2;
}

/** The cap token for a chain (USDG on both chains today). */
export function capTokenForChain(chainId: number): Addr {
  return agentWalletV2ForChain(chainId).capToken;
}
