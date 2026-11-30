// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

interface ISafeFreeze {
    function nonce() external view returns (uint256);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        bytes memory signatures
    ) external payable returns (bool success);
    function isModuleEnabled(address module) external view returns (bool);
}

/// @notice Kill the live exposure on the unmigrated v2 test wallet
///         0x6ec36d89b0a195357371787124c46ffc6ad3e359:
///         it still runs the OLD session-key module (0xa8eea6e2...),
///         which has the Warden H-01 pull-pattern bypass, and its agent
///         key 0x64312C35... is publicly derivable from
///         script/CreateTestWalletV2.s.sol (keccak256(block.timestamp,
///         "polypad-v2-test-agent")). The wallet holds $0 and has no
///         pull-capable target allowlisted, so nothing can be stolen
///         today — but the key must die now.
///
///         Two owner-signed Safe execTransactions (owner is the deployer,
///         sole owner, threshold 1 — same pattern as
///         script/MigrateWalletV2.s.sol, Nov 22):
///           1. revokeKey(test wallet, agent key) on the old module
///           2. setFrozen(test wallet, true) on the old module
///         No deployment. No funds move. The wallet stays a Safe owned
///         by the deployer; a fresh test wallet can be created properly
///         (random key) whenever testing is needed again.
///
///         Dry-run (simulation only, no broadcast):
///           CONFIRM_TEST_WALLET_FREEZE=yes DEPLOYER_PRIVATE_KEY=0x... \
///           forge script script/RevokeFreezeTestWalletV2.s.sol \
///             --rpc-url https://rpc.mainnet.chain.robinhood.com
///         Real run: same env + --broadcast
contract RevokeFreezeTestWalletV2 is Script {
    error FreezeNotConfirmed();
    error UnexpectedPreState();
    error SafeTxFailed();
    error PostCheckFailed();

    address internal constant SAFE = 0x6eC36d89B0a195357371787124c46ffC6ad3E359;
    address internal constant OLD_MODULE = 0xA8eEa6e2EB81ae31d95566dC28F7e4BC1bb7Aec9;
    address internal constant AGENT_KEY = 0x64312C35E2D50a0abdbC4984256387Ba4ea5D134;

    uint256 internal _pk;

    function run() external {
        if (
            keccak256(bytes(vm.envString("CONFIRM_TEST_WALLET_FREEZE"))) !=
            keccak256(bytes("yes"))
        ) revert FreezeNotConfirmed();
        _pk = vm.envUint("DEPLOYER_PRIVATE_KEY");

        // Pre-checks: old module enabled, key active, wallet not frozen.
        require(ISafeFreeze(SAFE).isModuleEnabled(OLD_MODULE), "old module not enabled");
        require(_isKeyActive(), "agent key not active");
        require(!_isFrozen(), "wallet already frozen");
        console2.log("Pre-check OK: old module enabled, agent key active, not frozen. Nonce:", ISafeFreeze(SAFE).nonce());

        vm.startBroadcast(_pk);

        // 1. Revoke the publicly-derivable agent key on the old module.
        _execSafe(
            OLD_MODULE,
            abi.encodeWithSignature("revokeKey(address,address)", SAFE, AGENT_KEY)
        );
        console2.log("1. revokeKey done");

        // 2. Freeze the wallet on the old module (blocks all agent executes).
        _execSafe(
            OLD_MODULE,
            abi.encodeWithSignature("setFrozen(address,bool)", SAFE, true)
        );
        console2.log("2. setFrozen(true) done");

        vm.stopBroadcast();

        // Post-checks (reads, no broadcast needed).
        require(!_isKeyActive(), "key still active");
        require(_isFrozen(), "wallet not frozen");
        console2.log("Post-check OK: agent key inactive, wallet frozen.");
        console2.log("TEST WALLET NEUTRALIZED");
    }

    function _isKeyActive() internal view returns (bool) {
        (bool ok, bytes memory ret) = OLD_MODULE.staticcall(
            abi.encodeWithSignature("isKeyActive(address,address)", SAFE, AGENT_KEY)
        );
        require(ok, "isKeyActive call failed");
        return abi.decode(ret, (bool));
    }

    function _isFrozen() internal view returns (bool) {
        (bool ok, bytes memory ret) = OLD_MODULE.staticcall(
            abi.encodeWithSignature("frozen(address)", SAFE)
        );
        require(ok, "frozen call failed");
        return abi.decode(ret, (bool));
    }

    /// @notice One owner-signed Safe transaction: sign the SafeTx hash with
    ///         the deployer key and execTransaction it. safeTxGas/baseGas/
    ///         gasPrice are 0 (deployer pays the outer gas, no refund).
    function _execSafe(address to, bytes memory data) internal {
        uint256 nonce = ISafeFreeze(SAFE).nonce();
        bytes32 txHash = ISafeFreeze(SAFE).getTransactionHash(
            to, 0, data, 0, 0, 0, 0, address(0), address(0), nonce
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_pk, txHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        bool ok = ISafeFreeze(SAFE).execTransaction(
            to, 0, data, 0, 0, 0, 0, address(0), address(0), sig
        );
        if (!ok) revert SafeTxFailed();
    }
}
