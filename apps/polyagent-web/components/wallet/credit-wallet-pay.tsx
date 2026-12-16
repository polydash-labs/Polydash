"use client";

/**
 * Pay for Polyagent Chat Credits from the connected crypto wallet — one tap,
 * the wallet shows its own confirmation, nothing auto-executes.
 * Sends ETH / USDG / $Polydash on Robinhood Chain to the treasury;
 * the existing watcher/submit flow credits the balance after
 * confirmations. Manual send-to-address stays as fallback.
 * Loaded on demand so wagmi/Privy stays out of first-load JS.
 */

import { useState } from "react";
import { useAccount, useSendTransaction, useSwitchChain } from "wagmi";
import { useAppKit } from "@reown/appkit/react";
import { usePrivy, useWallets } from "@privy-io/react-auth";
import { encodeFunctionData, erc20Abi, parseEther, parseUnits } from "viem";
import { HOOD_CHAIN_ID, POLYDASH_ADDRESS, USDG_HOOD_ADDRESS } from "@/lib/credits/constants";
import { privyEnabled } from "@/lib/privy-config";
import { truncateAddress } from "@/lib/wallet-display";
import { walletConnectConfigured } from "./wallet-config";

export type CreditAsset = "eth" | "usdg" | "polydash";

interface Props {
  asset: CreditAsset;
  amountDollars: number;
  /** Crypto units to send (ETH or $Polydash); null while price loads. USDG = dollars. */
  cryptoAmount: number | null;
  treasury: string;
  linked: string[];
  onSent: (txHash: string) => void;
}

function buildTx(props: Props): { to: `0x${string}`; data?: `0x${string}`; value: bigint } | null {
  const treasury = props.treasury as `0x${string}`;
  if (props.asset === "eth") {
    if (!props.cryptoAmount || props.cryptoAmount <= 0) return null;
    return { to: treasury, value: parseEther(props.cryptoAmount.toFixed(18)) };
  }
  if (props.asset === "usdg") {
    return {
      to: USDG_HOOD_ADDRESS,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [treasury, parseUnits(props.amountDollars.toFixed(2), 6)],
      }),
      value: 0n,
    };
  }
  if (!props.cryptoAmount || props.cryptoAmount <= 0) return null;
  return {
    to: POLYDASH_ADDRESS,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [treasury, parseUnits(props.cryptoAmount.toFixed(2), 18)],
    }),
    value: 0n,
  };
}

function label(props: Props): string {
  const asset = props.asset === "eth" ? "ETH" : props.asset === "usdg" ? "USDG" : "$Polydash";
  return `Sign and pay $${props.amountDollars.toFixed(2)} with ${asset} — receive ${Math.round(props.amountDollars * 100).toLocaleString()} Chat Credits`;
}

function usePay(props: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const pay = async (send: (tx: NonNullable<ReturnType<typeof buildTx>>) => Promise<string>) => {
    const tx = buildTx(props);
    if (!tx || busy) return;
    setBusy(true);
    setError("");
    try {
      const hash = await send(tx);
      setSent(hash);
      props.onSent(hash);
    } catch {
      setError("You declined in your wallet, or the wallet couldn't send. Nothing was sent — you can also send manually to the address below.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, sent, pay, ready: buildTx(props) !== null };
}

function Status({ error, sent }: { error: string; sent: string }) {
  if (sent)
    return (
      <p className="broker-card-note" role="status">
        Payment sent — confirming on Robinhood Chain. Your balance updates here automatically
        after 10 confirmations.
      </p>
    );
  if (error)
    return (
      <p className="broker-card-note" role="status">
        {error}
      </p>
    );
  return null;
}

function ExternalWalletPay(props: Props) {
  const { address, isConnected } = useAccount();
  const { open } = useAppKit();
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();
  const { busy, error, sent, pay, ready } = usePay(props);

  if (!isConnected || !address) {
    return (
      <div className="broker-card-actions">
        <button type="button" className="broker-approve" onClick={() => void open()}>
          Connect wallet to pay
        </button>
        <p className="broker-card-note">
          Connect the linked wallet ({props.linked[0] ? truncateAddress(props.linked[0]) : "step 1"})
          and pay in one tap. Nothing moves until you confirm in your wallet.
        </p>
      </div>
    );
  }
  const isLinked = props.linked.some((w) => w.toLowerCase() === address.toLowerCase());
  return (
    <div className="broker-card-actions">
      <button
        type="button"
        className="broker-approve"
        disabled={busy || !ready || !isLinked || sent !== ""}
        onClick={() =>
          void pay(async (tx) => {
            await switchChainAsync({ chainId: HOOD_CHAIN_ID }).catch(() => undefined);
            return sendTransactionAsync({ ...tx, chainId: HOOD_CHAIN_ID });
          })
        }
      >
        {busy ? "Waiting for your wallet…" : sent ? "Payment sent ✓" : `${label(props)} (${truncateAddress(address)})`}
      </button>
      {!isLinked && (
        <p className="broker-card-note" role="status">
          This connected wallet ({truncateAddress(address)}) isn&rsquo;t linked to your account, so
          a payment from it wouldn&rsquo;t credit. Connect your linked wallet
          {props.linked[0] ? ` (${truncateAddress(props.linked[0])})` : ""} instead.
        </p>
      )}
      {!ready && isLinked && (
        <p className="broker-card-note">Fetching the live price first — the pay button unlocks in a moment.</p>
      )}
      <Status error={error} sent={sent} />
    </div>
  );
}

function PrivyWalletPay(props: Props) {
  const { authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { busy, error, sent, pay, ready } = usePay(props);
  const wallet = wallets.find((w) => w.walletClientType === "privy") ?? wallets[0];
  if (!authenticated || !wallet) return null;
  const isLinked = props.linked.some((w) => w.toLowerCase() === wallet.address.toLowerCase());
  return (
    <div className="broker-card-actions">
      <button
        type="button"
        className="broker-approve"
        disabled={busy || !ready || !isLinked || sent !== ""}
        onClick={() =>
          void pay(async (tx) => {
            await wallet.switchChain(HOOD_CHAIN_ID).catch(() => undefined);
            const provider = await wallet.getEthereumProvider();
            return (await provider.request({
              method: "eth_sendTransaction",
              params: [
                {
                  from: wallet.address,
                  to: tx.to,
                  data: tx.data,
                  value: `0x${tx.value.toString(16)}`,
                },
              ],
            })) as string;
          })
        }
      >
        {busy ? "Waiting for your wallet…" : sent ? "Payment sent ✓" : label(props)}
      </button>
      <p className="broker-card-note">
        Pays from your Polyagent wallet ({truncateAddress(wallet.address)}) on Robinhood Chain.
        {!isLinked ? " Link this wallet in step 1 first so the payment credits." : ""}
      </p>
      <Status error={error} sent={sent} />
    </div>
  );
}

function BothWalletsPay(props: Props) {
  const { isConnected } = useAccount();
  const { authenticated } = usePrivy();
  if (isConnected) return <ExternalWalletPay {...props} />;
  if (authenticated) return <PrivyWalletPay {...props} />;
  return <ExternalWalletPay {...props} />;
}

export default function CreditWalletPay(props: Props) {
  if (walletConnectConfigured && privyEnabled) return <BothWalletsPay {...props} />;
  if (walletConnectConfigured) return <ExternalWalletPay {...props} />;
  if (privyEnabled) return <PrivyWalletPay {...props} />;
  return null;
}
