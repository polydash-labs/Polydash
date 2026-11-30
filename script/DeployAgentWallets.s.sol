// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {PolypadSessionKeyModule} from "../src/agent-wallet/PolypadSessionKeyModule.sol";
import {PolypadWalletFactory} from "../src/agent-wallet/PolypadWalletFactory.sol";

/// @notice Deploy the Polypad agent wallets (Phase 1 v1) on Robinhood Chain:
///         the session-key module, then the wallet factory. Deploys ONLY
///         these two new contracts — no live contract is touched. The
///         factory points at the live Safe v1.3.0 singleton via the live
///         v1.4.1 proxy factory; neither Safe contract is redeployed.
///
///         What it deploys:
///           1. `PolypadSessionKeyModule` — Safe module enforcing the agent
///              key policy (allowlist, per-token per-payment/daily/weekly
///              caps, expiry, active-hours window, freeze) + backup-key
///              owner rotation with a 2-day timelock.
///           2. `PolypadWalletFactory` — one-call wallet creation: deploys
///              the Safe proxy, enables the module, sets the key policy +
///              caps + allowlist + backup key, then removes itself as owner
///              (final owners == [user], threshold == 1).
///
///         After deploy, record the addresses in
///         deployments/robinhood-chain.json and verify on Sourcify (see
///         src/agent-wallet/README.md). No production launch until the
///         scoped-audit question resolves (spec §8.4).
///
/// @dev Dry-run (no broadcast, no key needed — simulation only):
///      CONFIRM_AGENT_WALLETS_DEPLOY=yes \
///      forge script script/DeployAgentWallets.s.sol \
///        --rpc-url https://robinhood.drpc.org \
///        --sender 0x9a21c75aC263cC43125E70200636f6397f8776d0 --unlocked
///      Real run (deployer key required, never in chat or files):
///      ... same env ... forge script script/DeployAgentWallets.s.sol \
///        --rpc-url https://robinhood.drpc.org --broadcast --private-key 0x...
contract DeployAgentWallets is Script {
    error DeployNotConfirmed();

    /// @notice Safe singleton v1.3.0 on Robinhood Chain (4663). The v1.4.1
    ///         singleton is NOT deployed on 4663 and is NOT used.
    address internal constant SAFE_SINGLETON_V130 = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;
    /// @notice SafeProxyFactory v1.4.1 on Robinhood Chain (4663).
    address internal constant SAFE_PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;

    function run() external {
        if (keccak256(bytes(vm.envString("CONFIRM_AGENT_WALLETS_DEPLOY"))) != keccak256(bytes("yes"))) {
            revert DeployNotConfirmed();
        }
        vm.startBroadcast();
        PolypadSessionKeyModule module = new PolypadSessionKeyModule();
        PolypadWalletFactory factory =
            new PolypadWalletFactory(SAFE_SINGLETON_V130, SAFE_PROXY_FACTORY, address(module));
        vm.stopBroadcast();

        console2.log("PolypadSessionKeyModule:", address(module));
        console2.log("PolypadWalletFactory:   ", address(factory));
        console2.log("Safe singleton (v1.3.0):", factory.singleton());
        console2.log("Safe proxy factory:     ", address(factory.proxyFactory()));
        console2.log("Session module:         ", address(factory.module()));
        console2.log("Rotation timelock:      ", module.ROTATION_TIMELOCK());
        console2.log("USDG:                   ", factory.USDG());
        console2.log("Record both addresses in deployments/robinhood-chain.json,");
        console2.log("then verify on Sourcify (see src/agent-wallet/README.md).");
    }
}
