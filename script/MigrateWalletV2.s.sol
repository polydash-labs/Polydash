// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

interface ISafeMigrate {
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
    function enableModule(address module) external;
    function disableModule(address prevModule, address module) external;
    function setFallbackHandler(address handler) external;
    function getModulesPaginated(address start, uint256 pageSize)
        external
        view
        returns (address[] memory array, address next);
}

/// @notice Migrate Jon's v2 agent wallet 0x76106bfbE487402a381cA8B7411eF7262d7dE70F
///         from the Nov 21 v2 modules to the Nov 22 Warden fix-round redeploy
///         (commit 9f43140). Owner is the deployer (sole owner, threshold 1),
///         so each step is one owner-signed Safe execTransaction.
///
///         Order is new-first so the wallet is never without a configured
///         module: enable the new session-key module, re-create the exact
///         policy on it (agent key, expiry, USDG cap, allowlist, backup
///         key — all read from the old module before this run), enable the
///         new 4337 module, point the fallback handler at it, then disable
///         the two old modules. The ERC-8004 identity (agentId 26299) is
///         owned by the Safe and is untouched. The wallet holds 0 ETH / 0
///         USDG, so there is no spend window to worry about.
///
///         Dry-run (simulation only, no broadcast):
///           CONFIRM_WALLET_V2_MIGRATION=yes DEPLOYER_PRIVATE_KEY=0x... \
///           forge script script/MigrateWalletV2.s.sol \
///             --rpc-url https://rpc.mainnet.chain.robinhood.com
///         Real run:
///           ... same env ... forge script script/MigrateWalletV2.s.sol \
///             --rpc-url https://rpc.mainnet.chain.robinhood.com --broadcast
contract MigrateWalletV2 is Script {
    error MigrateNotConfirmed();
    error UnexpectedModules();
    error SafeTxFailed();

    address internal constant SAFE = 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f;
    address internal constant OLD_MODULE = 0xA8eEa6e2EB81ae31d95566dC28F7e4BC1bb7Aec9;
    address internal constant OLD_4337 = 0x987bBCBcD83b023361DB96967D74A32672FfdaF7;
    address internal constant NEW_MODULE = 0xB8A927dfd18D87f5a041706b14424CBBA59Db270;
    address internal constant NEW_4337 = 0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5;

    address internal constant AGENT_KEY = 0x29A06C1CF960c6AF76E42F586817116A2114f3f3;
    address internal constant BACKUP_KEY = 0x976A793c51C5266382B6A949D8C3F13428bC8Aa5;
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant SPEND_VAULT = 0xDb5544a977b0dF881268746F2C47F049da579486;
    address internal constant REGISTRY = 0x514e352A12F3DB3d4cA649dD328776390e1725eF;
    address internal constant SCORE = 0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b;
    uint256 internal constant EXPIRY = 1803089198; // 90 days from Nov 21, 2026
    uint256 internal constant USDG_CAP = 5_000_000_000; // $5,000, 6 decimals

    /// @notice Fallback-handler namespaced slot: keccak256("fallback_manager.handler.address").
    bytes32 internal constant FALLBACK_SLOT =
        0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;

    uint256 internal _pk;

    function run() external {
        if (
            keccak256(bytes(vm.envString("CONFIRM_WALLET_V2_MIGRATION"))) !=
            keccak256(bytes("yes"))
        ) revert MigrateNotConfirmed();
        _pk = vm.envUint("DEPLOYER_PRIVATE_KEY");

        // Pre-check: modules must be exactly [OLD_4337, OLD_MODULE].
        (address[] memory mods, ) = ISafeMigrate(SAFE).getModulesPaginated(address(0x1), 10);
        if (mods.length != 2 || mods[0] != OLD_4337 || mods[1] != OLD_MODULE) {
            revert UnexpectedModules();
        }
        console2.log("Pre-check OK: modules are [OLD_4337, OLD_MODULE], nonce", ISafeMigrate(SAFE).nonce());

        vm.startBroadcast(_pk);

        // 1. Enable the new session-key module (list: [NEW_MODULE, OLD_4337, OLD_MODULE]).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.enableModule, (NEW_MODULE)));
        console2.log("1. enabled NEW_MODULE");

        // 2. Re-create the policy on the new module (all onlySafe, via the Safe).
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature(
                "setKeyPolicy(address,address,uint256,uint8,uint8)", SAFE, AGENT_KEY, EXPIRY, 0, 0
            )
        );
        console2.log("2. setKeyPolicy on NEW_MODULE");
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature(
                "setTokenCaps(address,address,address,(uint256))", SAFE, AGENT_KEY, USDG, USDG_CAP
            )
        );
        console2.log("3. setTokenCaps USDG 5,000,000,000 on NEW_MODULE");
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature(
                "setAllowedTarget(address,address,bool)", SAFE, SPEND_VAULT, true
            )
        );
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature("setAllowedTarget(address,address,bool)", SAFE, REGISTRY, true)
        );
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature("setAllowedTarget(address,address,bool)", SAFE, SCORE, true)
        );
        console2.log("4-6. setAllowedTarget x3 on NEW_MODULE");
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature("setBackupKey(address,address)", SAFE, BACKUP_KEY)
        );
        console2.log("7. setBackupKey on NEW_MODULE");

        // 8. Enable the new 4337 module (list: [NEW_4337, NEW_MODULE, OLD_4337, OLD_MODULE]).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.enableModule, (NEW_4337)));
        console2.log("8. enabled NEW_4337");

        // 9. Point the fallback handler at the new 4337 module.
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.setFallbackHandler, (NEW_4337)));
        console2.log("9. setFallbackHandler NEW_4337");

        // 10. Disable the old 4337 module (prev is NEW_MODULE in the current list).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.disableModule, (NEW_MODULE, OLD_4337)));
        console2.log("10. disabled OLD_4337");

        // 11. Disable the old session-key module (prev is NEW_MODULE).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.disableModule, (NEW_MODULE, OLD_MODULE)));
        console2.log("11. disabled OLD_MODULE");

        vm.stopBroadcast();

        // Post-checks (reads, no broadcast needed).
        (address[] memory finalMods, ) = ISafeMigrate(SAFE).getModulesPaginated(address(0x1), 10);
        console2.log("Final modules:");
        for (uint256 i = 0; i < finalMods.length; i++) console2.log("  ", finalMods[i]);
        address handler = address(uint160(uint256(vm.load(SAFE, FALLBACK_SLOT))));
        console2.log("Fallback handler:", handler);
        require(finalMods.length == 2 && finalMods[0] == NEW_4337 && finalMods[1] == NEW_MODULE, "modules mismatch");
        require(handler == NEW_4337, "fallback mismatch");
        console2.log("MIGRATION COMPLETE");
    }

    /// @notice One owner-signed Safe transaction: sign the SafeTx hash with
    ///         the deployer key and execTransaction it. safeTxGas/baseGas/
    ///         gasPrice are 0 (deployer pays the outer gas, no refund).
    function _execSafe(address to, bytes memory data) internal {
        uint256 nonce = ISafeMigrate(SAFE).nonce();
        bytes32 txHash = ISafeMigrate(SAFE).getTransactionHash(
            to, 0, data, 0, 0, 0, 0, address(0), address(0), nonce
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_pk, txHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        bool ok = ISafeMigrate(SAFE).execTransaction(
            to, 0, data, 0, 0, 0, 0, address(0), address(0), sig
        );
        if (!ok) revert SafeTxFailed();
    }
}
