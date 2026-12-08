import { capSummary, formatEthBalance, formatUsd, truncateAddress, walletStatusLine } from "../lib/wallet-display";
import { useAgent } from "../state";

/**
 * The agent wallet, visible in the chat view itself — not buried in
 * Settings or on the Wallet page. Read-only: every number comes from
 * the live Arbitrum read, refreshed every 30 seconds, on window focus,
 * and after any approval is decided. Sending stays off, and the strip
 * says so.
 */
export function WalletStrip() {
  const agent = useAgent();
  const address = agent.settings.agentWalletAddress.trim();
  const view = agent.walletView;
  const status = agent.walletStatus;

  if (!address) {
    return (
      <div className="wallet-strip" aria-label="Agent wallet">
        <span>
          <b>Agent wallet</b> — No agent wallet saved yet. Add its address on the Wallet page and its
          balance and daily limit will show here.
        </span>
        <button className="ghost small" type="button" onClick={() => agent.setView("wallet")}>
          Open Wallet
        </button>
      </div>
    );
  }

  if (status === "loading" && !view) {
    return (
      <div className="wallet-strip" aria-label="Agent wallet">
        <span>
          <b>Agent wallet</b> {truncateAddress(address)} — Reading your wallet…
        </span>
      </div>
    );
  }

  if (status === "error" || !view) {
    return (
      <div className="wallet-strip" aria-label="Agent wallet">
        <span>
          <b>Agent wallet</b> {truncateAddress(address)} — Couldn&apos;t read the wallet right now — try
          again.
          {agent.walletError ? ` ${agent.walletError}` : ""}
        </span>
        <button className="ghost small" type="button" onClick={() => void agent.refreshWallet()}>
          Try again
        </button>
        <button className="ghost small" type="button" onClick={() => agent.setView("wallet")}>
          Wallet
        </button>
      </div>
    );
  }

  const cap = capSummary(view.policy?.dailyCap ?? null, view.policy?.dailySpent ?? null);
  const statusLine = walletStatusLine(view);
  return (
    <div className="wallet-strip" aria-label="Agent wallet">
      <span>
        <b>Agent wallet</b> {truncateAddress(view.address)}
      </span>
      <span className="pill">
        Balance: <b>{formatEthBalance(view.ethBalance)}</b>
        {view.capTokenBalance != null ? ` · $${Number(view.capTokenBalance).toFixed(2)} USDG` : ""}
      </span>
      {cap.cap != null && (
        <span className="pill">
          Daily limit: <b>{formatUsd(cap.cap)}</b>
        </span>
      )}
      {cap.spent != null && (
        <span className="pill">
          Spent today: <b>{formatUsd(cap.spent)}</b>
        </span>
      )}
      {cap.left != null && (
        <span className="pill">
          Left today: <b>{formatUsd(cap.left)}</b>
        </span>
      )}
      {view.frozen === true && <span className="pill">Frozen</span>}
      {statusLine && <span>{statusLine}</span>}
      <span>Sending is off for now.</span>
      <button className="ghost small" type="button" onClick={() => void agent.refreshWallet()}>
        Refresh
      </button>
      <button className="ghost small" type="button" onClick={() => void agent.openTopUp()}>
        Top up
      </button>
      <button className="ghost small" type="button" onClick={() => agent.setView("wallet")}>
        Wallet
      </button>
    </div>
  );
}
