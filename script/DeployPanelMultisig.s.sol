// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

interface ISafe {
    function setup(
        address[] calldata _owners,
        uint256 _threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
}

/// @notice Deploys the agent-earn panel multisig: a plain Safe proxy, 2-of-3.
/// @dev Env: PRIVATE_KEY (deployer; transient only — never commit).
///      Signers named by Jon, Nov 27, 2026. Factory + singleton are the pairing
///      already proven on Robinhood Chain by WalletFactoryV2:
///        singleton    Safe v1.3.0  0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552
///        proxyFactory (v1.4.1)     0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
///      No modules, no fallback handler, no setup payment — a plain multisig
///      whose only job is executing panel decisions (panelResolve) and fee
///      config on AgentEarnEscrow. Normal job flow never touches it.
///      forge script script/DeployPanelMultisig.s.sol --rpc-url robinhood --broadcast
contract DeployPanelMultisig is Script {
    address internal constant SINGLETON = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;
    address internal constant PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;

    // Panel signers (Jon, Nov 27, 2026). Signer 2 is an EIP-7702 delegated
    // account (delegate 0x63c0c19a282a1b52b07dd5a65b58948a07dae32b) — a smart
    // wallet, still a valid Safe owner.
    address internal constant SIGNER_1 = 0x10e45A14a55CB248Ad15237FA3961c4dB1d62B65;
    address internal constant SIGNER_2 = 0x89df38Df79C0a7E96214c596ceF5773d2ac353F1;
    address internal constant SIGNER_3 = 0x976A793c51C5266382B6A949D8C3F13428bC8Aa5;

    function run() external returns (address proxy) {
        uint256 pk = vm.envUint("PRIVATE_KEY");

        address[] memory owners = new address[](3);
        owners[0] = SIGNER_1;
        owners[1] = SIGNER_2;
        owners[2] = SIGNER_3;

        bytes memory initializer = abi.encodeCall(
            ISafe.setup,
            (owners, 2, address(0), bytes(""), address(0), address(0), 0, payable(address(0)))
        );

        vm.startBroadcast(pk);
        proxy = ISafeProxyFactory(PROXY_FACTORY).createProxyWithNonce(SINGLETON, initializer, 0);
        vm.stopBroadcast();

        console2.log("PanelMultisig:", proxy);
        console2.log("threshold:", ISafe(proxy).getThreshold());
        address[] memory onchainOwners = ISafe(proxy).getOwners();
        for (uint256 i = 0; i < onchainOwners.length; i++) {
            console2.log("owner:", onchainOwners[i]);
        }
    }
}
