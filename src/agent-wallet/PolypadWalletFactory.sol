// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PolypadSessionKeyModule} from "./PolypadSessionKeyModule.sol";

enum Operation {
    Call,
    DelegateCall
}

/// @dev Minimal Safe (v1.3.0 / v1.4.1) interface — only what the factory
///      calls. Signatures match both versions.
interface ISafeForFactory {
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
    function enableModule(address module) external;
    function removeOwner(address prevOwner, address owner, uint256 _threshold) external;
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function nonce() external view returns (uint256);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
    function approveHash(bytes32 hashToApprove) external;
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        bytes calldata signatures
    ) external payable returns (bool success);
}

/// @dev Minimal SafeProxyFactory (v1.4.1) interface.
interface ISafeProxyFactoryForFactory {
    function createProxyWithNonce(address _singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
    function proxyCreationCode() external view returns (bytes memory);
}

/// @title PolypadWalletFactory
/// @notice Thin helper that deploys a fully-configured agent wallet (a Safe
///         proxy) in ONE user transaction. The factory is a TRANSIENT owner:
///         the Safe is set up with owners [factory, user] and threshold 1,
///         the factory (as owner) executes the configuration transactions,
///         then removes itself, leaving owners == [user] and threshold == 1.
///         The factory never retains any control over the wallet.
///
/// @dev How a contract owner executes Safe transactions: the factory calls
///      `approveHash` on the SafeTx hash for each configuration tx, then
///      calls `execTransaction` with an approved-hash signature (v == 1, r ==
///      factory address, s == 0). This is the standard Safe flow for
///      contract owners; it is proven by the fork tests against the live
///      v1.3.0 singleton on Robinhood Chain.
///      The factory deploys proxies pointing at the Safe v1.3.0 singleton
///      (0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552) via the v1.4.1 proxy
///      factory (0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67). The v1.4.1
///      singleton is NOT deployed on Robinhood Chain and is NOT used.
///      The minimal Safe interfaces below were checked against
///      safe-contracts v1.4.1 (lib/safe-contracts); v1.3.0 exposes the same
///      signatures for every function used here.
///      Contracts are unaudited (Slither only).
contract PolypadWalletFactory {
    /// @notice Safe singleton v1.3.0 on Robinhood Chain (4663).
    address public immutable singleton;
    /// @notice SafeProxyFactory v1.4.1 on Robinhood Chain (4663).
    ISafeProxyFactoryForFactory public immutable proxyFactory;
    /// @notice The session-key module enabled on every wallet.
    PolypadSessionKeyModule public immutable module;

    /// @notice USDG on Robinhood Chain (6 decimals) — the settlement token
    ///         the presets are denominated in.
    address public constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    /// @notice Default session-key lifetime for preset wallets: 90 days.
    uint256 public constant SESSION_EXPIRY = 90 days;
    /// @notice Sentinel owner used as prevOwner for the first owner.
    address internal constant SENTINEL_OWNERS = address(0x1);

    /// @notice Preset ids: 0 = Small, 1 = Medium, 2 = Large.
    uint8 public constant PRESET_SMALL = 0;
    uint8 public constant PRESET_MEDIUM = 1;
    uint8 public constant PRESET_LARGE = 2;

    /// @notice Everything the factory needs to configure one agent key.
    struct PolicyInput {
        uint256 expiry;
        uint8 startHour;
        uint8 endHour;
        address[] tokens;
        PolypadSessionKeyModule.TokenCaps[] caps;
        address[] allowedTargets;
    }

    event WalletCreated(address indexed safe, address indexed owner, address indexed agentKey);

    error ZeroAddress();
    error InvalidPreset();
    error InvalidPolicy();
    error KeysMustDiffer();
    error SafeTxFailed();

    constructor(address _singleton, address _proxyFactory, address _module) {
        if (_singleton == address(0) || _proxyFactory == address(0) || _module == address(0)) {
            revert ZeroAddress();
        }
        singleton = _singleton;
        proxyFactory = ISafeProxyFactoryForFactory(_proxyFactory);
        module = PolypadSessionKeyModule(_module);
    }

    // ---- Presets (USDG, 6 decimals) ----

    /// @notice Per-payment / daily / weekly USDG caps for a preset.
    ///         Small:  $0.10 / $1   / $7
    ///         Medium: $1    / $10  / $70
    ///         Large:  $10   / $100 / $700
    function presetCaps(uint8 preset) public pure returns (PolypadSessionKeyModule.TokenCaps memory) {
        if (preset == PRESET_SMALL) {
            return PolypadSessionKeyModule.TokenCaps({
                perPayment: 100_000,
                daily: 1_000_000,
                weekly: 7_000_000
            });
        } else if (preset == PRESET_MEDIUM) {
            return PolypadSessionKeyModule.TokenCaps({
                perPayment: 1_000_000,
                daily: 10_000_000,
                weekly: 70_000_000
            });
        } else if (preset == PRESET_LARGE) {
            return PolypadSessionKeyModule.TokenCaps({
                perPayment: 10_000_000,
                daily: 100_000_000,
                weekly: 700_000_000
            });
        }
        revert InvalidPreset();
    }

    /// @notice Build a PolicyInput from a preset: USDG caps only, 90-day
    ///         expiry, always-active window. ETH caps are 0 under presets
    ///         (the agent cannot move ETH from the Safe until the owner sets
    ///         an ETH cap via setTokenCaps); add other tokens with
    ///         createWallet + a full PolicyInput.
    function presetPolicy(uint8 preset, address[] calldata allowedTargets)
        public
        view
        returns (PolicyInput memory policy)
    {
        address[] memory tokens = new address[](1);
        tokens[0] = USDG;
        PolypadSessionKeyModule.TokenCaps[] memory caps = new PolypadSessionKeyModule.TokenCaps[](1);
        caps[0] = presetCaps(preset);
        policy = PolicyInput({
            expiry: block.timestamp + SESSION_EXPIRY,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowedTargets
        });
    }

    // ---- Creation ----

    /// @notice Deploy a wallet with a full custom policy. One user
    ///         transaction; the caller pays the gas (cents on 4663).
    function createWallet(
        address owner,
        address backupKey,
        address agentKey,
        PolicyInput calldata policy,
        uint256 saltNonce
    ) external returns (address safe) {
        _validateInputs(owner, backupKey, agentKey, policy);
        bytes memory initializer = _setupInitializer(owner);
        safe = proxyFactory.createProxyWithNonce(singleton, initializer, saltNonce);
        _configure(safe, backupKey, agentKey, policy);
        emit WalletCreated(safe, owner, agentKey);
    }

    /// @notice Deploy a wallet with a preset (Small / Medium / Large).
    ///         USDG caps from presetCaps, 90-day expiry, always active.
    function createWalletWithPreset(
        address owner,
        address backupKey,
        address agentKey,
        uint8 preset,
        address[] calldata allowedTargets,
        uint256 saltNonce
    ) external returns (address safe) {
        PolicyInput memory policy = presetPolicy(preset, allowedTargets);
        _validateInputs(owner, backupKey, agentKey, policy);
        bytes memory initializer = _setupInitializer(owner);
        safe = proxyFactory.createProxyWithNonce(singleton, initializer, saltNonce);
        _configure(safe, backupKey, agentKey, policy);
        emit WalletCreated(safe, owner, agentKey);
    }

    // ---- Prediction (CREATE2) ----

    /// @notice Predict the wallet address for a createWallet call with the
    ///         same parameters (same saltNonce). Matches createProxyWithNonce.
    function predictWalletAddress(
        address owner,
        address /* backupKey */,
        address /* agentKey */,
        PolicyInput calldata /* policy */,
        uint256 saltNonce
    ) external view returns (address predicted) {
        // The address depends only on the owner (via the setup initializer)
        // and the saltNonce — the policy is configured after deployment, so
        // it is not part of the derivation. Policy params are accepted for
        // call-site symmetry with createWallet and are not validated here,
        // so prediction stays usable after the policy expiry passes.
        if (owner == address(0)) revert ZeroAddress();
        bytes memory initializer = _setupInitializer(owner);
        bytes memory deploymentData =
            abi.encodePacked(proxyFactory.proxyCreationCode(), uint256(uint160(singleton)));
        bytes32 salt = keccak256(abi.encodePacked(keccak256(initializer), saltNonce));
        bytes32 hash = keccak256(
            abi.encodePacked(bytes1(0xff), address(proxyFactory), salt, keccak256(deploymentData))
        );
        predicted = address(uint160(uint256(hash)));
    }

    // ---- Internal ----

    function _validateInputs(address owner, address backupKey, address agentKey, PolicyInput memory policy)
        internal
        view
    {
        if (owner == address(0) || backupKey == address(0) || agentKey == address(0)) revert ZeroAddress();
        if (agentKey == owner || agentKey == backupKey) revert KeysMustDiffer();
        if (policy.expiry <= block.timestamp) revert InvalidPolicy();
        if (policy.startHour > 23 || policy.endHour > 23) revert InvalidPolicy();
        if (policy.tokens.length != policy.caps.length) revert InvalidPolicy();
    }

    function _setupInitializer(address owner) internal view returns (bytes memory) {
        address[] memory owners = new address[](2);
        owners[0] = address(this);
        owners[1] = owner;
        return abi.encodeCall(
            ISafeForFactory.setup, (owners, 1, address(0), "", address(0), address(0), 0, payable(address(0)))
        );
    }

    /// @notice Configure the freshly deployed Safe, then remove the factory
    ///         as owner. Runs entirely inside createWallet.
    function _configure(address safe, address backupKey, address agentKey, PolicyInput memory policy) internal {
        // 1. Enable the session-key module.
        _exec(safe, safe, abi.encodeCall(ISafeForFactory.enableModule, (address(module))));
        // 2. Register the agent key + policy.
        _exec(
            safe,
            address(module),
            abi.encodeCall(
                module.setKeyPolicy, (safe, agentKey, policy.expiry, policy.startHour, policy.endHour)
            )
        );
        // 3. Per-token caps.
        for (uint256 i = 0; i < policy.tokens.length; i++) {
            _exec(
                safe,
                address(module),
                abi.encodeCall(module.setTokenCaps, (safe, agentKey, policy.tokens[i], policy.caps[i]))
            );
        }
        // 4. Allowlisted targets.
        for (uint256 i = 0; i < policy.allowedTargets.length; i++) {
            _exec(
                safe,
                address(module),
                abi.encodeCall(module.setAllowedTarget, (safe, policy.allowedTargets[i], true))
            );
        }
        // 5. Backup key (recovery only).
        _exec(safe, address(module), abi.encodeCall(module.setBackupKey, (safe, backupKey)));
        // 6. Remove the factory as owner; owners == [user], threshold == 1.
        _exec(safe, safe, abi.encodeCall(ISafeForFactory.removeOwner, (SENTINEL_OWNERS, address(this), 1)));
    }

    /// @notice Execute one Safe transaction as the factory (transient owner)
    ///         using a pre-approved-hash contract signature.
    function _exec(address safe, address to, bytes memory data) internal {
        uint256 nonce = ISafeForFactory(safe).nonce();
        bytes32 txHash = ISafeForFactory(safe).getTransactionHash(
            to, 0, data, Operation.Call, 0, 0, 0, address(0), address(0), nonce
        );
        ISafeForFactory(safe).approveHash(txHash);
        // Approved-hash signature: v == 1, r == approver address, s == 0.
        // (v == 0 is the EIP-1271 contract-signature path, which would call
        // isValidSignature on the factory — NOT what we want.)
        bytes memory signatures = abi.encodePacked(uint256(uint160(address(this))), bytes32(uint256(0)), uint8(1));
        bool success = ISafeForFactory(safe).execTransaction(
            to, 0, data, Operation.Call, 0, 0, 0, address(0), address(0), signatures
        );
        if (!success) revert SafeTxFailed();
    }
}
