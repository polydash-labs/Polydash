#!/usr/bin/env bash
# Polydash Codespace setup — installs the pinned toolchain and warms the build.
# Runs once at Codespace creation (devcontainer.json postCreateCommand).
#
# No secrets here, ever. RPC endpoints (ROBINHOOD_RPC_URL / FORK_RPC_URL)
# and deploy keys (PRIVATE_KEY / ARB_MULTISIG) are Codespace secrets or
# local env vars — never committed, never in this file.
set -euo pipefail

FOUNDRY_VERSION="1.9.0"

echo "==> Foundry ${FOUNDRY_VERSION}"
if ! command -v foundryup >/dev/null 2>&1; then
  curl -L https://foundry.paradigm.xyz | bash
fi
export PATH="$HOME/.foundry/bin:$PATH"
# --install pins the exact release (verified: foundryup --help lists -i/--install).
foundryup --install "${FOUNDRY_VERSION}"
forge --version
cast --version

echo "==> Git submodules (lib/: forge-std, openzeppelin-contracts, v4-core, safe-contracts, account-abstraction)"
git submodule update --init --recursive

echo "==> Node / npm"
node --version
npm --version

echo "==> Python"
python3 --version

echo "==> forge build (full via_ir build — warms the compiler cache)"
forge build

echo
echo "Ready. Useful commands:"
echo "  forge test                     # full suite (FOUNDRY_PROFILE=ci matches CI)"
echo "  forge fmt --check              # CI runs this; do not commit unformatted"
echo "  forge coverage --ir-minimum --no-match-coverage \"test|script\" --report summary"
echo
echo "Arbitrum deploy dry runs (simulation only — the throwaway key below is"
echo "Anvil account #0, already documented in the scripts themselves):"
echo "  CONFIRM_ARBITRUM_AGENT_WALLETS_DEPLOY=yes forge script script/DeployArbitrumAgentWallets.s.sol --rpc-url https://arb1.arbitrum.io/rpc --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f3ff80"
echo "  # Funds dry run needs the Arbitrum Safe to exist first (ARB_MULTISIG):"
echo "  CONFIRM_ARBITRUM_FUNDS_DEPLOY=yes ARB_MULTISIG=<arbitrum-safe> forge script script/DeployArbitrumFunds.s.sol --rpc-url https://arb1.arbitrum.io/rpc --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f3ff80"
