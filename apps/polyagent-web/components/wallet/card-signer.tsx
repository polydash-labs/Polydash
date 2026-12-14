"use client";

/**
 * Web signing for an approved broker card (Phase 3, spec §8).
 *
 * Loaded on demand only when the user taps "Sign in your wallet" on a
 * card, so wagmi/Privy signing code stays out of the chat bundle.
 * Flow, always user-initiated, never auto-execute:
 * 1. POST /api/cards/sign — the server prepares unsigned transactions
 *    from the stored card (escrow may answer "still screening" with
 *    no steps; then this shows the note and a Check again button).
 * 2. The user's own wallet signs each step (Reown/wagmi external
 *    wallet, or the Privy embedded wallet for email sign-in). The
 *    wallet shows its own confirmation for every step.
 * 3. POST /api/cards/verify with the tx hashes — the server verifies
 *    them on-chain before the card may say "done".
 * Declining in the wallet sends nothing and says so plainly.
 */

import { useCallback, useRef, useState } from "react";
import { useAccount, useSendTransaction, useSwitchChain } from "wagmi";
import { useAppKit } from "@reown/appkit/react";
import { usePrivy, useWallets } from "@privy-io/react-auth";
import type { BrokerCard } from "@/lib/broker-cards";
import { HOOD_CHAIN_ID } from "@/lib/credits/constants";
import { privyEnabled } from "@/lib/privy-config";
import { truncateAddress } from "@/lib/wallet-display";
import { walletConnectConfigured } from "./wallet-config";

interface SignerProps {
  card: BrokerCard;
  token: string;
  onUpdate: (card: BrokerCard) => void;
}

type Phase = "idle" | "preparing" | "ready" | "signing" | "verifying" | "waiting";

function useCardSigning({ card, token, onUpdate }: SignerProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [steps, setSteps] = useState<NonNullable<BrokerCard["execution"]["signing_steps"]>>(
    card.execution.signing_steps ?? [],
  );
  const running = useRef(false);

  /** Step 1: server prepares unsigned transactions from the stored
   * card. The user reads the step descriptions before any wallet
   * prompt — preparing moves nothing. */
  const prepare = useCallback(
    async (signer: string) => {
      if (running.current) return;
      running.current = true;
      setError("");
      try {
        setPhase("preparing");
        const res = await fetch("/api/cards/sign", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ cardId: card.card_id, signer }),
        });
        const body = (await res.json().catch(() => ({}))) as { card?: BrokerCard; error?: string };
        if (body.card) onUpdate(body.card);
        if (!res.ok) {
          setError(body.error ?? "Could not prepare signing. Nothing was sent.");
          setPhase("idle");
          return;
        }
        const preparedSteps = body.card?.execution.signing_steps ?? [];
        setSteps(preparedSteps);
        // No steps = escrow screening / job in progress; the card
        // note says where things stand and Check again re-runs this.
        setPhase(preparedSteps.length > 0 ? "ready" : "waiting");
      } catch {
        setError("Couldn't reach the server. Nothing was sent.");
        setPhase("idle");
      } finally {
        running.current = false;
      }
    },
    [card.card_id, token, onUpdate],
  );

  /** Step 2: the user's wallet signs each prepared step, then the
   * server verifies the hashes on-chain before marking done. */
  const sign = useCallback(
    async (signStep: (step: NonNullable<BrokerCard["execution"]["signing_steps"]>[number]) => Promise<string>) => {
      if (running.current || steps.length === 0) return;
      running.current = true;
      setError("");
      try {
        setPhase("signing");
        const txHashes: string[] = [];
        for (const step of steps) {
          try {
            txHashes.push(await signStep(step));
          } catch {
            setError(
              txHashes.length > 0
                ? "You declined in your wallet partway through. The earlier step may have gone through — tap Sign again to finish, or check the card."
                : "You declined in your wallet. Nothing was sent.",
            );
            setPhase("ready");
            return;
          }
        }
        setPhase("verifying");
        // Receipts can take a few seconds to mine; the server answers
        // 202 while pending and only marks done after verifying.
        for (let attempt = 0; attempt < 15; attempt++) {
          const verifyRes = await fetch("/api/cards/verify", {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ cardId: card.card_id, txHashes }),
          });
          const verifyBody = (await verifyRes.json().catch(() => ({}))) as {
            card?: BrokerCard;
            error?: string;
            pending?: boolean;
          };
          if (verifyBody.card) onUpdate(verifyBody.card);
          if (verifyRes.ok) {
            setSteps([]);
            setPhase("idle");
            return;
          }
          if (verifyBody.pending && attempt < 14) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            continue;
          }
          setError(verifyBody.error ?? "Could not verify that on-chain yet. Tap Sign again in a moment to re-check.");
          setPhase("ready");
          return;
        }
      } catch {
        setError("Couldn't reach the server. Check your wallet before retrying.");
        setPhase("ready");
      } finally {
        running.current = false;
      }
    },
    [card.card_id, token, onUpdate, steps],
  );

  return { phase, error, steps, prepare, sign };
}

function phaseLabel(phase: Phase, card: BrokerCard): string {
  switch (phase) {
    case "preparing":
      return "Preparing…";
    case "signing":
      return "Waiting for your wallet…";
    case "verifying":
      return "Confirming on-chain…";
    case "ready":
      return "Sign in your wallet";
    case "waiting":
      return "Check again";
    default:
      return card.type === "escrow" && card.execution.job_id && !card.execution.signing_steps?.length
        ? "Check status / prepare the lock"
        : "Prepare signing";
  }
}

/** The prepared steps, in plain words, before the wallet prompt. */
function StepsList({ steps }: { steps: NonNullable<BrokerCard["execution"]["signing_steps"]> }) {
  if (steps.length === 0) return null;
  return (
    <ol className="broker-card-steps">
      {steps.map((step, i) => (
        <li key={`${step.kind}-${i}`}>
          Step {i + 1}: {step.description}
        </li>
      ))}
    </ol>
  );
}

/** External wallet path (Reown/wagmi): wallet sign-in users. */
function ExternalWalletSigner(props: SignerProps) {
  const { address, isConnected } = useAccount();
  const { open } = useAppKit();
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();
  const { phase, error, steps, prepare, sign } = useCardSigning(props);
  const busy = phase === "preparing" || phase === "signing" || phase === "verifying";

  if (!isConnected || !address) {
    return (
      <div className="broker-card-actions">
        <button type="button" className="broker-approve" onClick={() => void open()}>
          Connect wallet to sign
        </button>
        <p className="broker-card-note">
          Connect the wallet linked to your account. Nothing moves until you sign in it.
        </p>
      </div>
    );
  }
  return (
    <div className="broker-card-actions">
      <StepsList steps={steps} />
      <button
        type="button"
        className="broker-approve"
        disabled={busy}
        onClick={() =>
          phase === "ready"
            ? void sign(async (step) => {
                try {
                  await switchChainAsync({ chainId: HOOD_CHAIN_ID });
                } catch {
                  // The wallet may already be on Robinhood Chain; the
                  // send below names the chain either way.
                }
                return sendTransactionAsync({
                  to: step.to as `0x${string}`,
                  data: step.data as `0x${string}`,
                  value: BigInt(step.value),
                  chainId: HOOD_CHAIN_ID,
                });
              })
            : void prepare(address)
        }
      >
        {busy
          ? phaseLabel(phase, props.card)
          : phase === "ready"
            ? `Sign in your wallet (${truncateAddress(address)})`
            : phaseLabel(phase, props.card)}
      </button>
      {error && <p className="broker-card-note" role="status">{error}</p>}
    </div>
  );
}

/** Privy embedded wallet path: email sign-in users. */
function PrivyWalletSigner(props: SignerProps) {
  const { authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { phase, error, steps, prepare, sign } = useCardSigning(props);
  const busy = phase === "preparing" || phase === "signing" || phase === "verifying";
  const wallet = wallets.find((w) => w.walletClientType === "privy") ?? wallets[0];

  if (!authenticated || !wallet) return null;
  return (
    <div className="broker-card-actions">
      <StepsList steps={steps} />
      <button
        type="button"
        className="broker-approve"
        disabled={busy}
        onClick={() =>
          phase === "ready"
            ? void sign(async (step) => {
                await wallet.switchChain(HOOD_CHAIN_ID).catch(() => undefined);
                const provider = await wallet.getEthereumProvider();
                const hash = (await provider.request({
                  method: "eth_sendTransaction",
                  params: [
                    {
                      from: wallet.address,
                      to: step.to,
                      data: step.data,
                      value: `0x${BigInt(step.value).toString(16)}`,
                    },
                  ],
                })) as string;
                return hash;
              })
            : void prepare(wallet.address)
        }
      >
        {busy ? phaseLabel(phase, props.card) : phaseLabel(phase, props.card)}
      </button>
      <p className="broker-card-note">Signs with your Polyagent wallet ({truncateAddress(wallet.address)}).</p>
      {error && <p className="broker-card-note" role="status">{error}</p>}
    </div>
  );
}

/** Both wallet paths configured: a connected external wallet wins;
 * otherwise the Privy embedded wallet (email sign-in) signs. One
 * button, never two competing sign prompts. */
function BothWalletsSigner(props: SignerProps) {
  const { isConnected } = useAccount();
  const { authenticated } = usePrivy();
  if (isConnected) return <ExternalWalletSigner {...props} />;
  if (authenticated) return <PrivyWalletSigner {...props} />;
  return <ExternalWalletSigner {...props} />;
}

export default function CardSigner(props: SignerProps) {
  if (walletConnectConfigured && privyEnabled) return <BothWalletsSigner {...props} />;
  if (walletConnectConfigured) return <ExternalWalletSigner {...props} />;
  if (privyEnabled) return <PrivyWalletSigner {...props} />;
  return (
    <p className="broker-card-note">
      Wallet signing isn't set up on this deployment yet — nothing has moved. Finish on
      polypad.family with your wallet.
    </p>
  );
}
