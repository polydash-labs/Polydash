// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24; // ^, not exact: the v2 factory pulls in
// @account-abstraction (^0.8.28) via the 4337 module.

import {Script, console2} from "forge-std/Script.sol";
import {PolypadSessionKeyModuleV2} from "../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadWalletFactoryV2} from "../src/agent-wallet/PolypadWalletFactoryV2.sol";

/// @notice Create ONE test v2 wallet on Robinhood Chain (4663) to verify
///         the deployed v2 set end to end: Safe proxy + module v2 enabled
///         + 4337 module as fallback handler + 8004 identity owned by the
///         Safe. Owner + backup key = the deployer; the agent key is a
///         throwaway derived from the block (the wallet holds no funds and
///         the owner can freeze/revoke at any time). Daily cap $100 (USDG).
///         Allowed targets: USDG + POLYDASH (transfer-only test targets).
///
///         The factory address is passed via env FACTORY_V2 (deployed by
///         DeployAgentWalletsV2.s.sol).
///
/// @dev Dry-run: CONFIRM_TEST_WALLET_V2=yes FACTORY_V2=0x... forge script
///      script/CreateTestWalletV2.s.sol --rpc-url https://robinhood.drpc.org
///      --sender 0x9a21... --unlocked
///      Real run: ... --broadcast --private-key 0x...
contract CreateTestWalletV2 is Script {
    error NotConfirmed();
    error NoFactory();

    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant POLYDASH = 0x319525528f42167eF7fC18b77b889958080568e4;

    function run() external {
        if (keccak256(bytes(vm.envString("CONFIRM_TEST_WALLET_V2"))) != keccak256(bytes("yes"))) {
            revert NotConfirmed();
        }
        address factoryAddr = vm.envAddress("FACTORY_V2");
        if (factoryAddr == address(0)) revert NoFactory();
        PolypadWalletFactoryV2 factory = PolypadWalletFactoryV2(factoryAddr);

        address owner = msg.sender;
        address backup = msg.sender;
        // Throwaway agent key — MUST come from a proper random source via
        // TEST_AGENT_PK (e.g. `cast wallet new`). NEVER derive it from
        // block.timestamp + a constant: that is publicly derivable (the
        // Nov 22 run's keccak256(block.timestamp, "polypad-v2-test-agent")
        // key was recovered by brute-forcing the timestamp), and the old
        // "unrecoverable" comment was false. A key you lose track of must
        // be revoked/rotated, never assumed unrecoverable.
        uint256 agentPk = vm.envUint("TEST_AGENT_PK");
        address agentKey = vm.addr(agentPk);

        address[] memory allowed = new address[](2);
        allowed[0] = USDG;
        allowed[1] = POLYDASH;

        vm.startBroadcast();
        address safe = factory.createWallet(owner, backup, agentKey, 100_000_000, allowed, 1);
        vm.stopBroadcast();

        console2.log("Test wallet (Safe):        ", safe);
        console2.log("Owner:                     ", owner);
        console2.log("Agent key (throwaway):     ", agentKey);
        console2.log("isPolypadWallet:           ", factory.isPolypadWallet(safe));
        console2.log("agentKeyOf:                ", factory.module().agentKeyOf(safe));
        console2.log("identityURI:               ", factory.identityURI(safe));
        console2.log("Verify 8004 + 4337 with cast after this run (see the v2 design doc).");
    }
}
