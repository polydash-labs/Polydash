// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeploySessionKeyV3} from "../../script/agent-wallet/DeploySessionKeyV3.s.sol";

/// @notice CI guard for review round 2 (P1). The hashes below are the ones hard-coded in
///         script/agent-wallet/session_key_v3_migration.py (PINNED_*). If either contract source
///         changes, this test fails until the hashes are recomputed there, in this file and in
///         docs/security/session-key-v3.md, and the change is re-reviewed.
contract PolypadV3PinnedHashesTest is Test {
    bytes32 internal constant PINNED_V3_RUNTIME_HASH =
        0x8c92e972478b719a1abbc217698d430e07be9c907e8edb25b0bd3fe7a2883af1;
    // The out/ artifact's deployedBytecode has its immutable words zeroed, which is exactly the masked form.
    bytes32 internal constant PINNED_4337V3_MASKED_HASH =
        0x6c83892caa9e24e2a643f2bf13ba8a776d1f2b467889770e2d3b847c0eb8ffdb;
    uint256 internal constant PINNED_4337V3_CODE_LENGTH = 8824;

    function test_pinnedHashes_matchBuild() public {
        assertEq(new DeploySessionKeyV3().expectedV3RuntimeHash(), PINNED_V3_RUNTIME_HASH, "V3 hash");
        bytes memory code = vm.getDeployedCode("PolypadAgent4337ModuleV3.sol:PolypadAgent4337ModuleV3");
        assertEq(code.length, PINNED_4337V3_CODE_LENGTH, "4337V3 length");
        assertEq(keccak256(code), PINNED_4337V3_MASKED_HASH, "4337V3 masked hash");
    }
}
