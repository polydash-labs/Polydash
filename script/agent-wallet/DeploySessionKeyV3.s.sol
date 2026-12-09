// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {PolypadSessionKeyModuleV3} from "../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadAgent4337ModuleV3} from "../../src/agent-wallet/PolypadAgent4337ModuleV3.sol";

/// @notice Step A of the V3 migration (docs/security/session-key-v3.md):
///         deploys PolypadSessionKeyModuleV3, then PolypadAgent4337ModuleV3
///         pointed at it. NOT RUN by this PR. Broadcasting it on Robinhood
///         Chain needs Jon's explicit go on the exact transactions.
///         Dry run (no broadcast):
///           forge script script/agent-wallet/DeploySessionKeyV3.s.sol \
///             --rpc-url https://rpc.mainnet.chain.robinhood.com --sender 0x9a21c75aC263cC43125E70200636f6397f8776d0
///         After a real deployment, run the pre-sign check with the REAL
///         addresses: script/agent-wallet/session_key_v3_migration.py
contract DeploySessionKeyV3 is Script {
    address constant ENTRYPOINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    /// @notice Runtime code hash of V3 as compiled in THIS script's
    ///         compilation unit (the bytecode `run()` deploys). Used by the
    ///         pre-sign check; the out/ artifact can come from a different
    ///         compiler profile (via_ir vs no-ir) and is not a reliable
    ///         reference for V3.
    function expectedV3RuntimeHash() external pure returns (bytes32) {
        return keccak256(type(PolypadSessionKeyModuleV3).runtimeCode);
    }

    function run() external returns (address v3, address new4337) {
        vm.startBroadcast();
        v3 = address(new PolypadSessionKeyModuleV3());
        new4337 = address(new PolypadAgent4337ModuleV3(ENTRYPOINT_V07, v3));
        vm.stopBroadcast();
        require(PolypadAgent4337ModuleV3(payable(new4337)).SESSION_KEY_MODULE() == v3, "wiring");
        console2.log("PolypadSessionKeyModuleV3", v3);
        console2.log("PolypadAgent4337ModuleV3", new4337);
    }
}
