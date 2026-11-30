// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24; // ^, not exact: the 4337 module pulls in
// @account-abstraction (^0.8.28), which an exact 0.8.24 pragma rejects.

import {Script, console2} from "forge-std/Script.sol";
import {PolypadSessionKeyModuleV2} from "../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../src/agent-wallet/PolypadWalletFactoryV2.sol";

/// @notice Deploy the Polypad agent-wallet v2 set on Robinhood Chain (4663):
///         session-key module v2 (decision-5 daily-cap-only), the ERC-4337
///         module (owner + agent-key UserOp paths), the paymaster
///         (UNFUNDED, inactive), and the v2 factory (8004 identity binding
///         at creation). ADDITIVE ONLY: no live contract is touched — the
///         v1 module/factory keep working, the 3 live v1 wallets are
///         untouched, and no funds/staking/launch/registry contract changes.
///
///         Deploy order (the factory <-> paymaster pair is circular, so
///         the paymaster is deployed with the deployer as a placeholder
///         factory and re-pointed with setFactory after the factory lands):
///           1. PolypadSessionKeyModuleV2
///           2. PolypadAgent4337Module (EntryPoint v0.7, module v2)
///           3. PolypadPaymaster (EntryPoint v0.7, placeholder factory)
///           4. PolypadWalletFactoryV2 (singleton, proxyFactory, module v2,
///              4337 module, 8004 Identity, USDG, paymaster)
///           5. paymaster.setFactory(factoryV2)
///
///         After deploy, record the addresses in
///         deployments/robinhood-chain.json and verify on Sourcify.
///         The paymaster is deployed UNFUNDED and INACTIVE — Jon funds it
///         separately (recommended 0.01 ETH; see the v2 design doc).
///
/// @dev Dry-run (no broadcast, no key needed — simulation only):
///      CONFIRM_AGENT_WALLETS_V2_DEPLOY=yes \
///      forge script script/DeployAgentWalletsV2.s.sol \
///        --rpc-url https://robinhood.drpc.org \
///        --sender 0x9a21c75aC263cC43125E70200636f6397f8776d0 --unlocked
///      Real run (deployer key required, never in chat or files):
///      ... same env ... forge script script/DeployAgentWalletsV2.s.sol \
///        --rpc-url https://robinhood.drpc.org --broadcast --private-key 0x...
contract DeployAgentWalletsV2 is Script {
    error DeployNotConfirmed();

    /// @notice Safe singleton v1.3.0 (canonical; same on Hood + Base).
    address internal constant SAFE_SINGLETON_V130 = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;
    /// @notice SafeProxyFactory v1.4.1 (canonical; same on Hood + Base).
    address internal constant SAFE_PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    /// @notice EntryPoint v0.7 (canonical; same on Hood + Base).
    address internal constant ENTRYPOINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    /// @notice ERC-8004 Identity registry (canonical; same on Hood + Base).
    address internal constant IDENTITY_8004 = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
    /// @notice USDG (6 decimals) — the cap token on Robinhood Chain.
    ///         On Base this would be USDC 0x833589fCD6eDb6E08f4c7C32D4f71b54bd029029
    ///         (re-confirm at Base deploy time).
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external {
        if (keccak256(bytes(vm.envString("CONFIRM_AGENT_WALLETS_V2_DEPLOY"))) != keccak256(bytes("yes"))) {
            revert DeployNotConfirmed();
        }
        vm.startBroadcast();
        PolypadSessionKeyModuleV2 moduleV2 = new PolypadSessionKeyModuleV2();
        PolypadAgent4337Module agent4337 = new PolypadAgent4337Module(ENTRYPOINT_V07, address(moduleV2));
        // Placeholder factory = the deployer; re-pointed below.
        PolypadPaymaster paymaster = new PolypadPaymaster(ENTRYPOINT_V07, msg.sender);
        PolypadWalletFactoryV2 factoryV2 = new PolypadWalletFactoryV2(
            SAFE_SINGLETON_V130,
            SAFE_PROXY_FACTORY,
            address(moduleV2),
            address(agent4337),
            IDENTITY_8004,
            USDG,
            address(paymaster)
        );
        paymaster.setFactory(address(factoryV2));
        vm.stopBroadcast();

        console2.log("PolypadSessionKeyModuleV2: ", address(moduleV2));
        console2.log("PolypadAgent4337Module:    ", address(agent4337));
        console2.log("PolypadPaymaster:          ", address(paymaster));
        console2.log("PolypadWalletFactoryV2:    ", address(factoryV2));
        console2.log("--- config reads ---");
        console2.log("factory.singleton:         ", factoryV2.singleton());
        console2.log("factory.module:            ", address(factoryV2.module()));
        console2.log("factory.agent4337:         ", factoryV2.agent4337Module());
        console2.log("factory.identityRegistry:  ", address(factoryV2.identityRegistry()));
        console2.log("factory.capToken (USDG):   ", factoryV2.capToken());
        console2.log("factory.paymaster:         ", factoryV2.paymaster());
        console2.log("paymaster.factory:         ", address(paymaster.factory()));
        console2.log("paymaster.entryPoint:      ", paymaster.entryPoint());
        console2.log("paymaster.active:          ", paymaster.active());
        console2.log("paymaster.perWalletCap:    ", paymaster.perWalletDailyCap());
        console2.log("paymaster.globalCap:       ", paymaster.globalDailyCap());
        console2.log("4337.entryPoint:           ", agent4337.SUPPORTED_ENTRYPOINT());
        console2.log("4337.sessionKeyModule:     ", agent4337.SESSION_KEY_MODULE());
        console2.log("Record the four addresses in deployments/robinhood-chain.json,");
        console2.log("then verify on Sourcify. Paymaster is UNFUNDED + INACTIVE.");
    }
}
