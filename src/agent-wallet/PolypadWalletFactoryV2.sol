// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {PolypadSessionKeyModuleV2} from "./PolypadSessionKeyModuleV2.sol";

enum OperationV2 {
    Call,
    DelegateCall
}

/// @dev Minimal Safe (v1.3.0 / v1.4.1) interface — only what the factory
///      calls. Signatures match both versions.
interface ISafeForFactoryV2 {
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
        OperationV2 operation,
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
        OperationV2 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        bytes calldata signatures
    ) external payable returns (bool success);
}

/// @dev Minimal SafeProxyFactory (v1.4.1) interface.
interface ISafeProxyFactoryForFactoryV2 {
    function createProxyWithNonce(address _singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
    function proxyCreationCode() external view returns (bytes memory);
}

/// @dev Minimal ERC-8004 Identity registry interface — only `register`.
interface IIdentityRegistryV2 {
    function register(string calldata agentURI) external returns (uint256 agentId);
}

/// @title PolypadWalletFactoryV2
/// @notice Thin helper that deploys a fully-configured agent wallet v2 (a
///         Safe proxy) in ONE user transaction. The factory is a TRANSIENT
///         owner: the Safe is set up with owners [factory, user] and
///         threshold 1, the factory (as owner) executes the configuration
///         transactions, then removes itself, leaving owners == [user] and
///         threshold == 1. The factory never retains any control over the
///         wallet.
///
///         What v2 adds over v1:
///         - the v2 session-key module (daily cap ONLY — Jon's decision 5;
///           the user picks ANY daily cap $1–$5000, no fixed presets),
///         - the PolypadAgent4337Module as fallback handler AND enabled
///           module (ERC-4337 UserOperations for owner AND agent key),
///         - an ERC-8004 identity registered to the Safe at creation
///           (best-effort: creation succeeds even if registration fails),
///         - `isPolypadWallet` registry, read by the paymaster.
///
///         All addresses are constructor params — NO hardcoded chain
///         addresses — so the same code deploys on Robinhood Chain (cap
///         token = USDG) and on Base (cap token = USDC). The v1 factory
///         and module are untouched; existing v1 wallets keep working.
///
/// @dev How a contract owner executes Safe transactions: the factory calls
///      `approveHash` on the SafeTx hash for each configuration tx, then
///      calls `execTransaction` with an approved-hash signature (v == 1, r ==
///      factory address, s == 0). This is the standard Safe flow for
///      contract owners; it is proven by the v1 fork tests against the live
///      v1.3.0 singleton on Robinhood Chain.
///      The factory deploys proxies pointing at the Safe v1.3.0 singleton
///      via the v1.4.1 proxy factory. The v1.4.1 singleton is NOT deployed
///      on Robinhood Chain and is NOT used.
///      Contracts are unaudited (Slither only); Jon chose no audit
///      (Nov 21, 2026) — verification is tests + Slither + Atlas's scans.
contract PolypadWalletFactoryV2 {
    /// @notice Safe singleton v1.3.0 (same canonical address on Hood + Base).
    address public immutable singleton;
    /// @notice SafeProxyFactory v1.4.1 (same canonical address on Hood + Base).
    ISafeProxyFactoryForFactoryV2 public immutable proxyFactory;
    /// @notice The v2 session-key module enabled on every wallet.
    PolypadSessionKeyModuleV2 public immutable module;
    /// @notice The ERC-4337 module (fallback handler + enabled module).
    address public immutable agent4337Module;
    /// @notice ERC-8004 Identity registry (same canonical address on Hood + Base).
    IIdentityRegistryV2 public immutable identityRegistry;
    /// @notice The 6-decimal stablecoin the daily cap is denominated in:
    ///         USDG on Robinhood Chain, USDC on Base.
    address public immutable capToken;
    /// @notice The paymaster that sponsors v2 wallets (informational; the
    ///         paymaster reads isPolypadWallet from this factory).
    address public immutable paymaster;

    /// @notice Default session-key lifetime: 90 days.
    uint256 public constant SESSION_EXPIRY = 90 days;
    /// @notice Minimum daily cap: $1 in the 6-decimal cap token.
    uint256 public constant MIN_DAILY_CAP = 1_000_000;
    /// @notice Maximum daily cap: $5000 in the 6-decimal cap token.
    uint256 public constant MAX_DAILY_CAP = 5_000_000_000;
    /// @notice Sentinel owner used as prevOwner for the first owner.
    address internal constant SENTINEL_OWNERS = address(0x1);

    /// @notice Wallets created by this factory (read by the paymaster).
    mapping(address => bool) public isPolypadWallet;

    /// @notice Everything the factory needs to configure one agent key.
    struct PolicyInput {
        uint256 expiry;
        uint8 startHour;
        uint8 endHour;
        address[] tokens;
        PolypadSessionKeyModuleV2.DailyCap[] caps;
        address[] allowedTargets;
    }

    event WalletCreatedV2(address indexed safe, address indexed owner, address indexed agentKey, uint256 dailyCap);
    event IdentityRegistered(address indexed safe, string agentURI);
    event IdentityRegistrationFailed(address indexed safe, string agentURI);

    error ZeroAddress();
    error NotOwner();
    error InvalidPolicy();
    error KeysMustDiffer();
    error SafeTxFailed();
    error DailyCapOutOfRange();

    constructor(
        address _singleton,
        address _proxyFactory,
        address _module,
        address _agent4337Module,
        address _identityRegistry,
        address _capToken,
        address _paymaster
    ) {
        if (
            _singleton == address(0) || _proxyFactory == address(0) || _module == address(0)
                || _agent4337Module == address(0) || _identityRegistry == address(0) || _capToken == address(0)
                || _paymaster == address(0)
        ) revert ZeroAddress();
        singleton = _singleton;
        proxyFactory = ISafeProxyFactoryForFactoryV2(_proxyFactory);
        module = PolypadSessionKeyModuleV2(_module);
        agent4337Module = _agent4337Module;
        identityRegistry = IIdentityRegistryV2(_identityRegistry);
        capToken = _capToken;
        paymaster = _paymaster;
    }

    // ---- Creation ----

    /// @notice Deploy a wallet with a user-picked daily cap ($1–$5000 in
    ///         the cap token). 90-day expiry, always-active window. One
    ///         user transaction; the caller pays the gas (cents on 4663).
    ///         Only the owner may create their own wallet (M-01 fix, Nov
    ///         22, 2026): the wallet address is predictable from (owner,
    ///         saltNonce), so a permissionless factory lets an attacker
    ///         front-run a counterfactual pre-funding with an
    ///         attacker-chosen policy. The owner creates their own wallet
    ///         in one transaction — the UX is unchanged.
    function createWallet(
        address owner,
        address backupKey,
        address agentKey,
        uint256 dailyCap,
        address[] calldata allowedTargets,
        uint256 saltNonce
    ) external returns (address safe) {
        if (msg.sender != owner) revert NotOwner();
        if (dailyCap < MIN_DAILY_CAP || dailyCap > MAX_DAILY_CAP) revert DailyCapOutOfRange();
        address[] memory tokens = new address[](1);
        tokens[0] = capToken;
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](1);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap({daily: dailyCap});
        PolicyInput memory policy = PolicyInput({
            expiry: block.timestamp + SESSION_EXPIRY,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowedTargets
        });
        _validateInputs(owner, backupKey, agentKey, policy);
        bytes memory initializer = _setupInitializer(owner);
        safe = proxyFactory.createProxyWithNonce(singleton, initializer, saltNonce);
        _configure(safe, backupKey, agentKey, policy);
        isPolypadWallet[safe] = true;
        emit WalletCreatedV2(safe, owner, agentKey, dailyCap);
    }

    /// @notice Deploy a wallet with a full custom policy (custom expiry /
    ///         hours, extra per-token daily caps). The cap-token daily cap
    ///         inside `policy` must still be within $1–$5000 if present.
    ///         Only the owner may create their own wallet (see
    ///         createWallet, M-01 fix).
    function createWalletCustom(
        address owner,
        address backupKey,
        address agentKey,
        PolicyInput calldata policy,
        uint256 saltNonce
    ) external returns (address safe) {
        if (msg.sender != owner) revert NotOwner();
        _validateInputs(owner, backupKey, agentKey, policy);
        bytes memory initializer = _setupInitializer(owner);
        safe = proxyFactory.createProxyWithNonce(singleton, initializer, saltNonce);
        _configure(safe, backupKey, agentKey, policy);
        isPolypadWallet[safe] = true;
        uint256 dailyCap = 0;
        for (uint256 i = 0; i < policy.tokens.length; i++) {
            if (policy.tokens[i] == capToken) dailyCap = policy.caps[i].daily;
        }
        emit WalletCreatedV2(safe, owner, agentKey, dailyCap);
    }

    // ---- Identity ----

    /// @notice The canonical ERC-8004 agent URI for a wallet: its Polypad
    ///         agent page. The 8004 identity registered at creation points
    ///         here; the frontend uses the same value for the "Link 8004
    ///         identity" action on existing wallets.
    function identityURI(address safe) public pure returns (string memory) {
        return string.concat("https://polypad.family/agents/wallets/", Strings.toHexString(uint256(uint160(safe)), 20));
    }

    // ---- Prediction (CREATE2) ----

    /// @notice Predict the wallet address for a createWallet call with the
    ///         same parameters (same saltNonce). Matches createProxyWithNonce.
    function predictWalletAddress(
        address owner,
        address /* backupKey */,
        address /* agentKey */,
        uint256 /* dailyCap */,
        address[] calldata /* allowedTargets */,
        uint256 saltNonce
    ) external view returns (address predicted) {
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
        for (uint256 i = 0; i < policy.tokens.length; i++) {
            if (policy.tokens[i] == capToken) {
                if (policy.caps[i].daily < MIN_DAILY_CAP || policy.caps[i].daily > MAX_DAILY_CAP) {
                    revert DailyCapOutOfRange();
                }
            }
        }
    }

    function _setupInitializer(address owner) internal view returns (bytes memory) {
        address[] memory owners = new address[](2);
        owners[0] = address(this);
        owners[1] = owner;
        return abi.encodeCall(
            ISafeForFactoryV2.setup,
            (owners, 1, address(0), "", agent4337Module, address(0), 0, payable(address(0)))
        );
    }

    /// @notice Configure the freshly deployed Safe, then remove the factory
    ///         as owner. Runs entirely inside createWallet.
    function _configure(address safe, address backupKey, address agentKey, PolicyInput memory policy) internal {
        // 1. Enable the v2 session-key module.
        _exec(safe, safe, abi.encodeCall(ISafeForFactoryV2.enableModule, (address(module))));
        // 2. Enable the ERC-4337 module (fallback handler was set at setup).
        _exec(safe, safe, abi.encodeCall(ISafeForFactoryV2.enableModule, (agent4337Module)));
        // 3. Register the agent key + policy.
        _exec(
            safe,
            address(module),
            abi.encodeCall(
                module.setKeyPolicy, (safe, agentKey, policy.expiry, policy.startHour, policy.endHour)
            )
        );
        // 4. Per-token daily caps.
        for (uint256 i = 0; i < policy.tokens.length; i++) {
            _exec(
                safe,
                address(module),
                abi.encodeCall(module.setTokenCaps, (safe, agentKey, policy.tokens[i], policy.caps[i]))
            );
        }
        // 5. Allowlisted targets.
        for (uint256 i = 0; i < policy.allowedTargets.length; i++) {
            _exec(
                safe,
                address(module),
                abi.encodeCall(module.setAllowedTarget, (safe, policy.allowedTargets[i], true))
            );
        }
        // 6. Backup key (recovery only).
        _exec(safe, address(module), abi.encodeCall(module.setBackupKey, (safe, backupKey)));
        // 7. ERC-8004 identity, best-effort: the wallet is created even if
        //    the registry call fails (owner can retry later).
        string memory uri = identityURI(safe);
        bool registered = _execOptional(
            safe, address(identityRegistry), abi.encodeCall(IIdentityRegistryV2.register, (uri))
        );
        if (registered) emit IdentityRegistered(safe, uri);
        else emit IdentityRegistrationFailed(safe, uri);
        // 8. Remove the factory as owner; owners == [user], threshold == 1.
        _exec(safe, safe, abi.encodeCall(ISafeForFactoryV2.removeOwner, (SENTINEL_OWNERS, address(this), 1)));
    }

    /// @notice Execute one Safe transaction as the factory (transient owner)
    ///         using a pre-approved-hash contract signature. Reverts on
    ///         failure.
    function _exec(address safe, address to, bytes memory data) internal {
        bool success = _execRaw(safe, to, data);
        if (!success) revert SafeTxFailed();
    }

    /// @notice Same as _exec, but returns false instead of reverting, so
    ///         the caller can treat a failure as best-effort.
    function _execOptional(address safe, address to, bytes memory data) internal returns (bool) {
        return _execRaw(safe, to, data);
    }

    function _execRaw(address safe, address to, bytes memory data) internal returns (bool) {
        uint256 nonce = ISafeForFactoryV2(safe).nonce();
        bytes32 txHash = ISafeForFactoryV2(safe).getTransactionHash(
            to, 0, data, OperationV2.Call, 0, 0, 0, address(0), address(0), nonce
        );
        ISafeForFactoryV2(safe).approveHash(txHash);
        // Approved-hash signature: v == 1, r == approver address, s == 0.
        bytes memory signatures = abi.encodePacked(uint256(uint160(address(this))), bytes32(uint256(0)), uint8(1));
        return ISafeForFactoryV2(safe).execTransaction(
            to, 0, data, OperationV2.Call, 0, 0, 0, address(0), address(0), signatures
        );
    }
}
