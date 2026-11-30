// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {ISafeMigrate} from "./MigrateWalletV2.s.sol";

/// @notice Finish Jon's v2 wallet migration (part 2 of 2). The first run
///         (script/MigrateWalletV2.s.sol) broadcast 5 of 11 steps, then the
///         mainnet RPC throttled receipt polling ("too_many_data_frames")
///         and the run died. On-chain state after part 1, verified:
///         modules [NEW_MODULE, OLD_4337, OLD_MODULE], policy + USDG cap +
///         2 of 3 allowlist targets set on the new module, backup key NOT
///         yet set, fallback handler still OLD_4337, Safe nonce 15.
///
///         This script does the remaining 6 steps: allowlist the Score
///         contract, set the backup key, enable the new 4337 module, point
///         the fallback handler at it, then disable both old modules.
///         Run it against the DRPC endpoint (the mainnet RPC throttled
///         polling in part 1):
///           CONFIRM_WALLET_V2_MIGRATION_PART2=yes DEPLOYER_PRIVATE_KEY=0x... \
///           forge script script/MigrateWalletV2Part2.s.sol \
///             --rpc-url https://robinhood.drpc.org --broadcast
contract MigrateWalletV2Part2 is Script {
    error MigrateNotConfirmed();
    error UnexpectedState();
    error SafeTxFailed();

    address internal constant SAFE = 0x76106BFBE487402A381Ca8b7411EF7262D7DE70f;
    address internal constant OLD_MODULE = 0xA8eEa6e2EB81ae31d95566dC28F7e4BC1bb7Aec9;
    address internal constant OLD_4337 = 0x987bBCBcD83b023361DB96967D74A32672FfdaF7;
    address internal constant NEW_MODULE = 0xB8A927dfd18D87f5a041706b14424CBBA59Db270;
    address internal constant NEW_4337 = 0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5;

    address internal constant BACKUP_KEY = 0x976A793c51C5266382B6A949D8C3F13428bC8Aa5;
    address internal constant SCORE = 0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b;

    bytes32 internal constant FALLBACK_SLOT =
        0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;

    uint256 internal _pk;

    function run() external {
        if (
            keccak256(bytes(vm.envString("CONFIRM_WALLET_V2_MIGRATION_PART2"))) !=
            keccak256(bytes("yes"))
        ) revert MigrateNotConfirmed();
        _pk = vm.envUint("DEPLOYER_PRIVATE_KEY");

        // Pre-check the exact intermediate state part 1 left behind.
        (address[] memory mods, ) = ISafeMigrate(SAFE).getModulesPaginated(address(0x1), 10);
        if (mods.length != 3 || mods[0] != NEW_MODULE || mods[1] != OLD_4337 || mods[2] != OLD_MODULE) {
            revert UnexpectedState();
        }
        console2.log("Pre-check OK: modules are [NEW_MODULE, OLD_4337, OLD_MODULE], nonce", ISafeMigrate(SAFE).nonce());

        vm.startBroadcast(_pk);

        // 6. Allowlist the Score contract on the new module.
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature("setAllowedTarget(address,address,bool)", SAFE, SCORE, true)
        );
        console2.log("6. setAllowedTarget Score on NEW_MODULE");

        // 7. Set the backup key on the new module.
        _execSafe(
            NEW_MODULE,
            abi.encodeWithSignature("setBackupKey(address,address)", SAFE, BACKUP_KEY)
        );
        console2.log("7. setBackupKey on NEW_MODULE");

        // 8. Enable the new 4337 module.
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.enableModule, (NEW_4337)));
        console2.log("8. enabled NEW_4337");

        // 9. Point the fallback handler at the new 4337 module.
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.setFallbackHandler, (NEW_4337)));
        console2.log("9. setFallbackHandler NEW_4337");

        // 10. Disable the old 4337 module (prev is NEW_MODULE).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.disableModule, (NEW_MODULE, OLD_4337)));
        console2.log("10. disabled OLD_4337");

        // 11. Disable the old session-key module (prev is NEW_MODULE).
        _execSafe(SAFE, abi.encodeCall(ISafeMigrate.disableModule, (NEW_MODULE, OLD_MODULE)));
        console2.log("11. disabled OLD_MODULE");

        vm.stopBroadcast();

        (address[] memory finalMods, ) = ISafeMigrate(SAFE).getModulesPaginated(address(0x1), 10);
        console2.log("Final modules:");
        for (uint256 i = 0; i < finalMods.length; i++) console2.log("  ", finalMods[i]);
        address handler = address(uint160(uint256(vm.load(SAFE, FALLBACK_SLOT))));
        console2.log("Fallback handler:", handler);
        require(finalMods.length == 2 && finalMods[0] == NEW_4337 && finalMods[1] == NEW_MODULE, "modules mismatch");
        require(handler == NEW_4337, "fallback mismatch");
        console2.log("MIGRATION COMPLETE");
    }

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
