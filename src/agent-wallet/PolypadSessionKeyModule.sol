// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @dev Minimal Safe interface (v1.3.0 and v1.4.1 share these ABIs).
///      Only the functions this module needs. Verified against
///      safe-contracts v1.4.1 interfaces; v1.3.0 (the deployed singleton on
///      Robinhood Chain) exposes the same signatures.
interface ISafeForModule {
    function execTransactionFromModule(address to, uint256 value, bytes memory data, EnumOperation operation)
        external
        returns (bool success);
    function getOwners() external view returns (address[] memory);
}

enum EnumOperation {
    Call,
    DelegateCall
}

/// @title PolypadSessionKeyModule
/// @notice Safe module that lets one designated agent key execute transactions
///         from a Safe, but ONLY inside an on-chain policy set by the Safe
///         owner: allowlisted target contracts, per-token per-payment / daily
///         / weekly caps, expiry, and an optional active-hours window. The
///         owner (the Safe itself) can freeze the wallet, revoke or rotate
///         the agent key, and change the policy at any time; the agent key
///         can never raise its own limits.
///
/// @dev Security notes for reviewers / the frontend:
///      - Admin functions are callable ONLY by the Safe itself
///        (msg.sender == safe), i.e. via a Safe execTransaction signed by
///        the owner. The agent key can never call them.
///      - `execute` refuses DelegateCall, refuses target == the module
///        itself and target == the Safe itself, and refuses frozen / expired
///        keys. Spent amounts are recorded BEFORE the external call, so a
///        re-entering allowlisted target cannot double-spend a cap.
///      - Caps are in RAW TOKEN UNITS (token.decimals), NOT in USD.
///        USDG has 6 decimals: Small preset $0.10 = 100_000, $1/day =
///        1_000_000. ETH caps are in wei. A cap of 0 means "not allowed".
///      - For ERC20 `transfer` / `transferFrom`, the amount in calldata is
///        checked against the caps and counted as spent. For `approve`, the
///        spender must be allowlisted, the amount must fit the per-payment
///        cap, and the amount is ALSO counted as spent immediately (the
///        spender could otherwise drain the allowance off-chain without the
///        module ever seeing a transfer). Any other calldata to an
///        allowlisted target passes the ETH value check only.
///      - Day = block.timestamp / 1 days, week = block.timestamp / 7 days
///        (UTC boundaries). Caps roll over automatically at the boundary.
///      - Active-hours window uses UTC hour = (block.timestamp / 3600) % 24.
///        startHour == endHour means "always" (0/0 is the same). Overnight
///        windows (e.g. 22 -> 06) are supported.
///      - Recovery: the backup key can start an owner rotation, but it only
///        completes after a 2-day timelock, and the owner can cancel it at
///        any time. A stolen backup key alone cannot take the wallet.
///      - The module holds no funds and cannot call other contracts' admin
///        functions. Blast radius of a module bug is one wallet's funds.
///      - Contracts are unaudited (Slither only) — see the repo SECURITY.md.
contract PolypadSessionKeyModule is ReentrancyGuard {
    /// @notice Sentinel address used as prevOwner for a single-owner Safe.
    address internal constant SENTINEL_OWNERS = address(0x1);

    /// @notice Timelock for backup-key owner rotation (2 days, matching the
    ///         fund two-day wait language).
    uint256 public constant ROTATION_TIMELOCK = 2 days;

    /// @notice Per-token spending caps, in raw token units.
    struct TokenCaps {
        uint256 perPayment;
        uint256 daily;
        uint256 weekly;
    }

    /// @notice Policy for one agent key on one Safe.
    struct KeyPolicy {
        address key;
        uint256 expiry;
        uint8 startHour;
        uint8 endHour;
        bool exists;
    }

    /// @notice Pending backup-key owner rotation.
    struct PendingRotation {
        address oldOwner;
        address newOwner;
        uint256 executeAfter;
        bool exists;
    }

    // ---- State ----

    /// @notice safe => key => policy.
    mapping(address => mapping(address => KeyPolicy)) public policies;
    /// @notice safe => key => token => caps. token == address(0) means ETH.
    mapping(address => mapping(address => mapping(address => TokenCaps))) public tokenCaps;
    /// @notice safe => key => tokens that have caps set (for rotation copy).
    mapping(address => mapping(address => address[])) public policyTokens;
    /// @notice safe => key => token => true once the token is in policyTokens.
    mapping(address => mapping(address => mapping(address => bool))) internal _hasTokenCap;
    /// @notice safe => key => token => day index => spent.
    mapping(address => mapping(address => mapping(address => mapping(uint256 => uint256)))) public spentDaily;
    /// @notice safe => key => token => week index => spent.
    mapping(address => mapping(address => mapping(address => mapping(uint256 => uint256)))) public spentWeekly;
    /// @notice safe => target => allowlisted.
    mapping(address => mapping(address => bool)) public allowedTargets;
    /// @notice safe => frozen.
    mapping(address => bool) public frozen;
    /// @notice safe => backup key (recovery only).
    mapping(address => address) public backupKey;
    /// @notice safe => pending owner rotation.
    mapping(address => PendingRotation) public pendingRotations;

    // ---- Events ----

    event KeyPolicySet(
        address indexed safe, address indexed key, uint256 expiry, uint8 startHour, uint8 endHour
    );
    event TokenCapsSet(
        address indexed safe, address indexed key, address indexed token, uint256 perPayment, uint256 daily, uint256 weekly
    );
    event AllowedTargetSet(address indexed safe, address indexed target, bool allowed);
    event KeyRevoked(address indexed safe, address indexed key);
    event KeyRotated(address indexed safe, address indexed oldKey, address indexed newKey);
    event BackupKeySet(address indexed safe, address indexed backupKey);
    event Frozen(address indexed safe);
    event Unfrozen(address indexed safe);
    event Executed(
        address indexed safe,
        address indexed key,
        address indexed target,
        address token,
        uint256 amount,
        uint256 value
    );
    event RotationInitiated(
        address indexed safe, address indexed oldOwner, address indexed newOwner, uint256 executeAfter
    );
    event RotationCancelled(address indexed safe, address indexed newOwner);
    event RotationCompleted(
        address indexed safe, address indexed oldOwner, address indexed newOwner
    );

    // ---- Errors ----

    error NotSafe();
    error NotBackupKey();
    error ZeroAddress();
    error ZeroKey();
    error NoPolicy();
    error KeyExpired();
    error WalletFrozen();
    error OutsideActiveHours();
    error TargetNotAllowed();
    error TargetForbidden();
    error DelegateCallForbidden();
    error CapExceeded();
    error InvalidWindow();
    error NoRotationPending();
    error RotationTooEarly();
    error RotationAlreadyPending();
    error NotSingleOwner();
    error ModuleCallFailed();
    error KeyAlreadyExists();
    error InvalidNewOwner();

    // ---- Modifiers ----

    /// @notice Only the Safe itself may call admin functions (i.e. the call
    ///         arrives via a Safe execTransaction signed by the owner).
    modifier onlySafe(address safe) {
        if (msg.sender != safe) revert NotSafe();
        _;
    }

    // ---- Admin (owner only, via the Safe) ----

    /// @notice Set (or update) a key's policy: expiry + active-hours window.
    ///         Does not touch token caps or the allowlist; use
    ///         setTokenCaps / setAllowedTarget for those.
    function setKeyPolicy(
        address safe,
        address key,
        uint256 expiry,
        uint8 startHour,
        uint8 endHour
    ) external onlySafe(safe) {
        if (key == address(0)) revert ZeroKey();
        if (startHour > 23 || endHour > 23) revert InvalidWindow();
        policies[safe][key] = KeyPolicy({
            key: key,
            expiry: expiry,
            startHour: startHour,
            endHour: endHour,
            exists: true
        });
        emit KeyPolicySet(safe, key, expiry, startHour, endHour);
    }

    /// @notice Set the per-token caps for a key. Caps are in raw token
    ///         units; token == address(0) means ETH (wei). A cap of 0 means
    ///         "not allowed" for that dimension.
    function setTokenCaps(
        address safe,
        address key,
        address token,
        TokenCaps calldata caps
    ) external onlySafe(safe) {
        if (key == address(0)) revert ZeroKey();
        if (!_hasTokenCap[safe][key][token]) {
            _hasTokenCap[safe][key][token] = true;
            policyTokens[safe][key].push(token);
        }
        tokenCaps[safe][key][token] = caps;
        emit TokenCapsSet(safe, key, token, caps.perPayment, caps.daily, caps.weekly);
    }

    /// @notice Allowlist (or remove) a target contract for a Safe.
    function setAllowedTarget(address safe, address target, bool allowed) external onlySafe(safe) {
        if (target == address(0) || target == address(this) || target == safe) revert TargetForbidden();
        allowedTargets[safe][target] = allowed;
        emit AllowedTargetSet(safe, target, allowed);
    }

    /// @notice Revoke an agent key immediately. Spent history is left in
    ///         place (harmless: the key can never execute again).
    function revokeKey(address safe, address key) external onlySafe(safe) {
        delete policies[safe][key];
        emit KeyRevoked(safe, key);
    }

    /// @notice Replace an agent key. The wallet address, registration and
    ///         score are untouched; policy, caps and allowlist carry over.
    ///         Spent counters restart for the new key (it has no history).
    function rotateKey(address safe, address oldKey, address newKey) external onlySafe(safe) {
        if (newKey == address(0)) revert ZeroKey();
        KeyPolicy memory policy = policies[safe][oldKey];
        if (!policy.exists) revert NoPolicy();
        if (policies[safe][newKey].exists) revert KeyAlreadyExists();
        policies[safe][newKey] = KeyPolicy({
            key: newKey,
            expiry: policy.expiry,
            startHour: policy.startHour,
            endHour: policy.endHour,
            exists: true
        });
        address[] storage tokens = policyTokens[safe][oldKey];
        for (uint256 i = 0; i < tokens.length; i++) {
            address token = tokens[i];
            tokenCaps[safe][newKey][token] = tokenCaps[safe][oldKey][token];
            _hasTokenCap[safe][newKey][token] = true;
            _hasTokenCap[safe][oldKey][token] = false;
            policyTokens[safe][newKey].push(token);
        }
        delete policies[safe][oldKey];
        delete policyTokens[safe][oldKey];
        emit KeyRotated(safe, oldKey, newKey);
    }

    /// @notice Set the backup key (recovery only). Only the Safe may set it.
    function setBackupKey(address safe, address newBackupKey) external onlySafe(safe) {
        if (newBackupKey == address(0)) revert ZeroAddress();
        backupKey[safe] = newBackupKey;
        emit BackupKeySet(safe, newBackupKey);
    }

    /// @notice Freeze (true) or unfreeze (false) the wallet. Frozen blocks
    ///         every agent-key execute; owner Safe transactions are unaffected.
    function setFrozen(address safe, bool freeze) external onlySafe(safe) {
        frozen[safe] = freeze;
        if (freeze) emit Frozen(safe);
        else emit Unfrozen(safe);
    }

    /// @notice Convenience unfreeze (same as setFrozen(safe, false)).
    function unfreeze(address safe) external onlySafe(safe) {
        frozen[safe] = false;
        emit Unfrozen(safe);
    }

    // ---- Recovery (backup key + 2-day timelock) ----

    /// @notice Start an owner rotation. Only the backup key may call it.
    ///         Only single-owner wallets are supported in v1; the current
    ///         sole owner is replaced. Completes only after ROTATION_TIMELOCK.
    function initiateOwnerRotation(address safe, address newOwner) external {
        if (msg.sender != backupKey[safe] || backupKey[safe] == address(0)) revert NotBackupKey();
        if (newOwner == address(0)) revert ZeroAddress();
        if (pendingRotations[safe].exists) revert RotationAlreadyPending();
        address[] memory owners = ISafeForModule(safe).getOwners();
        if (owners.length != 1) revert NotSingleOwner();
        address oldOwner = owners[0];
        if (newOwner == oldOwner) revert InvalidNewOwner();
        uint256 executeAfter = block.timestamp + ROTATION_TIMELOCK;
        pendingRotations[safe] =
            PendingRotation({oldOwner: oldOwner, newOwner: newOwner, executeAfter: executeAfter, exists: true});
        emit RotationInitiated(safe, oldOwner, newOwner, executeAfter);
    }

    /// @notice Cancel a pending rotation. Only the Safe (owner) may cancel.
    function cancelOwnerRotation(address safe) external onlySafe(safe) {
        PendingRotation memory pending = pendingRotations[safe];
        if (!pending.exists) revert NoRotationPending();
        delete pendingRotations[safe];
        emit RotationCancelled(safe, pending.newOwner);
    }

    /// @notice Complete a rotation after the timelock. Callable by anyone.
    ///         Executes Safe swapOwner(oldOwner, newOwner) via the module.
    function completeOwnerRotation(address safe) external nonReentrant {
        PendingRotation memory pending = pendingRotations[safe];
        if (!pending.exists) revert NoRotationPending();
        if (block.timestamp < pending.executeAfter) revert RotationTooEarly();
        delete pendingRotations[safe];
        bytes memory data = abi.encodeWithSignature(
            "swapOwner(address,address,address)", SENTINEL_OWNERS, pending.oldOwner, pending.newOwner
        );
        bool success = ISafeForModule(safe).execTransactionFromModule(safe, 0, data, EnumOperation.Call);
        if (!success) revert ModuleCallFailed();
        emit RotationCompleted(safe, pending.oldOwner, pending.newOwner);
    }

    // ---- Agent execution ----

    /// @notice Execute a transaction from the Safe as the agent key, if it
    ///         passes the key's policy. Only a registered agent key may call.
    function execute(
        address safe,
        address to,
        uint256 value,
        bytes calldata data,
        EnumOperation operation
    ) external nonReentrant {
        address key = msg.sender;
        KeyPolicy memory policy = policies[safe][key];
        if (!policy.exists) revert NoPolicy();
        if (block.timestamp > policy.expiry) revert KeyExpired();
        if (frozen[safe]) revert WalletFrozen();
        if (!_inActiveWindow(policy)) revert OutsideActiveHours();
        if (operation != EnumOperation.Call) revert DelegateCallForbidden();
        if (to == address(this) || to == safe) revert TargetForbidden();
        if (!allowedTargets[safe][to]) revert TargetNotAllowed();

        // Work out which token (if any) moves and how much, and charge it
        // against the caps BEFORE the external call.
        address token = address(0);
        uint256 amount = 0;
        if (value > 0) {
            _charge(safe, key, address(0), value);
        }
        if (data.length >= 4) {
            bytes4 selector = bytes4(data[:4]);
            if (selector == 0xa9059cbb) {
                // ERC20 transfer(address,uint256)
                (, uint256 transferAmount) = abi.decode(data[4:], (address, uint256));
                token = to;
                amount = transferAmount;
                _charge(safe, key, token, transferAmount);
            } else if (selector == 0x23b872dd) {
                // ERC20 transferFrom(address,address,uint256) — only the
                // Safe's own funds may move.
                (address from,, uint256 transferAmount) = abi.decode(data[4:], (address, address, uint256));
                if (from != safe) revert TargetForbidden();
                token = to;
                amount = transferAmount;
                _charge(safe, key, token, transferAmount);
            } else if (selector == 0x095ea7b3) {
                // ERC20 approve(address,uint256) — spender must be
                // allowlisted, amount within the per-payment cap, and the
                // amount counts as spent immediately (see contract docs).
                (address spender, uint256 approveAmount) = abi.decode(data[4:], (address, uint256));
                if (!allowedTargets[safe][spender]) revert TargetNotAllowed();
                token = to;
                amount = approveAmount;
                _charge(safe, key, token, approveAmount);
            }
        }

        bool success = ISafeForModule(safe).execTransactionFromModule(to, value, data, EnumOperation.Call);
        if (!success) revert ModuleCallFailed();
        emit Executed(safe, key, to, token, amount, value);
    }

    // ---- Views ----

    /// @notice Spent amounts for a key/token in the current day/week windows.
    function getSpent(address safe, address key, address token)
        external
        view
        returns (uint256 dailySpent, uint256 weeklySpent, uint256 day, uint256 week)
    {
        day = block.timestamp / 1 days;
        week = block.timestamp / 7 days;
        dailySpent = spentDaily[safe][key][token][day];
        weeklySpent = spentWeekly[safe][key][token][week];
    }

    /// @notice Tokens with caps set for a key (used by the frontend to list
    ///         the policy, and by rotateKey to copy caps).
    function getPolicyTokens(address safe, address key) external view returns (address[] memory) {
        return policyTokens[safe][key];
    }

    function getPolicy(address safe, address key) external view returns (KeyPolicy memory) {
        return policies[safe][key];
    }

    function getTokenCaps(address safe, address key, address token) external view returns (TokenCaps memory) {
        return tokenCaps[safe][key][token];
    }

    function getPendingRotation(address safe) external view returns (PendingRotation memory) {
        return pendingRotations[safe];
    }

    function isKeyActive(address safe, address key) external view returns (bool) {
        KeyPolicy memory policy = policies[safe][key];
        if (!policy.exists) return false;
        if (block.timestamp > policy.expiry) return false;
        if (frozen[safe]) return false;
        return _inActiveWindow(policy);
    }

    // ---- Internal ----

    function _inActiveWindow(KeyPolicy memory policy) internal view returns (bool) {
        if (policy.startHour == policy.endHour) return true; // always
        uint256 hour = (block.timestamp / 3600) % 24;
        if (policy.startHour < policy.endHour) {
            return hour >= policy.startHour && hour < policy.endHour;
        }
        // Overnight window, e.g. 22 -> 06.
        return hour >= policy.startHour || hour < policy.endHour;
    }

    /// @notice Check amount against per-payment / daily / weekly caps and
    ///         record it as spent. A zero amount never charges anything.
    function _charge(address safe, address key, address token, uint256 amount) internal {
        if (amount == 0) return;
        TokenCaps memory caps = tokenCaps[safe][key][token];
        if (amount > caps.perPayment) revert CapExceeded();
        uint256 day = block.timestamp / 1 days;
        uint256 week = block.timestamp / 7 days;
        if (spentDaily[safe][key][token][day] + amount > caps.daily) revert CapExceeded();
        if (spentWeekly[safe][key][token][week] + amount > caps.weekly) revert CapExceeded();
        spentDaily[safe][key][token][day] += amount;
        spentWeekly[safe][key][token][week] += amount;
    }
}
