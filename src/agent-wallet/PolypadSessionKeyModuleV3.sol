// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @dev Minimal Safe interface (v1.3.0 and v1.4.1 share these ABIs).
interface ISafeForModuleV3 {
    function execTransactionFromModule(address to, uint256 value, bytes memory data, EnumOperationV3 operation)
        external
        returns (bool success);
    function getOwners() external view returns (address[] memory);
    function isModuleEnabled(address module) external view returns (bool);
}

enum EnumOperationV3 {
    Call,
    DelegateCall
}

/// @title PolypadSessionKeyModuleV3
/// @notice V3 = V2 plus the H1 fix (Dec 5, 2026): V2's `_preCharge` only
///         parsed five ERC-20 selectors and let every other selector to an
///         allowlisted target through with the ETH-value check only. A
///         session key could therefore call a non-standard allowance
///         selector on an allowlisted capped token (for example Paxos /
///         USDG `increaseApproval(address,uint256)`, 0xd73dd623) and grant
///         an arbitrary address an unlimited allowance without any charge
///         against the daily cap; the allowance is then pulled outside the
///         module, where balance-delta accounting cannot see it
///         (PoC: polydash-security poc/test/SessionKeyBypass.t.sol).
///         V3 closes this in three layers, all enforced in `_execute`:
///         1. A global deny-list of allowance / operator / permit /
///            batch-wrapper selectors (see `isForbiddenSelector`), for ANY
///            target, so the agent key can never grant spending power
///            except through the parsed `approve` / `increaseAllowance`
///            paths (which require an allowlisted spender and charge the
///            daily cap).
///         2. Strict mode for capped tokens: when the target is a token
///            this key has a cap entry for, ONLY transfer, transferFrom,
///            approve, increaseAllowance and decreaseAllowance are accepted
///            (`isAllowedTokenSelector`). Any other calldata, including
///            empty calldata and short calldata, reverts.
///         3. A post-call allowance check on the parsed approve /
///            increaseAllowance / decreaseAllowance paths: the spender's
///            allowance after the call must not exceed what the module
///            charged for (fail-closed if `allowance` cannot be read).
///         Review round 1 (Polydash Blockchain Security, Dec 5, 2026):
///         - N4: an enabled Safe module can never be allowlisted
///           (`setAllowedTarget`) or called (`_execute`), so the key cannot
///           reach another module's admin functions as the Safe.
///         - N2 (partial): the deny-list also covers unmetered token
///           movements (ERC-721/1155 safeTransferFrom, Permit2
///           transferFrom, ERC-6909 transfer, ERC-777 send, ERC-1363
///           transferAndCall), and transfer / transferFrom / approve /
///           increaseAllowance need a NON-ZERO cap on the target (closes
///           the NFT tokenId-0 path). A full per-target selector allowlist
///           is deferred to V3.1 (see docs/security/session-key-v3.md).
///         Review round 2 (Dec 5, 2026): the ERC-4337 v0.7 EntryPoint
///         0x0000000071727De22E5E9d8BAf0edAc6f37da032 is a forbidden target
///         in `setAllowedTarget` and `_execute` (it holds the Safe's gas
///         deposit and `withdrawTo` is unmetered).
///         The external interface (function names, argument types,
///         selectors, events, storage getters) is unchanged from V2, so
///         PolypadWalletFactoryV2 and PolypadAgent4337Module work against a
///         V3 address with only their constructor argument changed. New in
///         V3: error `SelectorForbidden(bytes4)`, error
///         `AllowanceCheckFailed()`, and the pure views
///         `isForbiddenSelector` / `isAllowedTokenSelector`.
///
/// Original V2 notes follow.
/// @dev (V2) PolypadSessionKeyModuleV2
/// @notice Session-key module for agent wallets, v2 — implements Jon's
///         decision 5 (Nov 21, 2026): the session key's authority is bounded
///         ONLY by the user-picked daily cap ($1–$5000) + the target
///         allowlist + key expiry. There is NO per-payment cap, NO weekly
///         cap, and NO owner-approval step for big moves: a single payment
///         may be up to the full daily cap, and anything that would exceed
///         the daily cap fails on-chain. The owner can still freeze the
///         wallet, revoke or rotate the key instantly.
///
///         Two execution paths:
///         - `execute` — DIRECT path: the agent key calls the module
///           itself (msg.sender == key), as in v1.
///         - `executeVia4337` — ERC-4337 path: called via the Safe (the
///           PolypadAgent4337Module validated the agent key's signature on
///           the UserOp first, then ran it through
///           execTransactionFromModule). The full policy is re-enforced
///           here, so validation-time checks are fail-fast only.
///
///         Recovery is unchanged from v1: backup key + 2-day timelock.
///
/// @dev Security notes (same posture as v1, plus the v2 differences):
///      - Admin functions are callable ONLY by the Safe itself
///        (msg.sender == safe). The agent key can never call them.
///      - `execute` / `executeVia4337` refuse DelegateCall, refuse target
///        == the module itself and target == the Safe itself, and refuse
///        frozen / expired keys. Spent amounts are recorded BEFORE the
///        external call, so a re-entering allowlisted target cannot
///        double-spend a cap.
///      - Caps are in RAW TOKEN UNITS (token.decimals), NOT in USD. USDG /
///        USDC have 6 decimals: $1/day = 1_000_000, $5000/day =
///        5_000_000_000. ETH caps are in wei. A cap of 0 means "not
///        allowed".
///      - For ERC20 `transfer` / `transferFrom`, the amount in calldata is
///        checked against the daily cap and counted as spent. For
///        `approve`, the spender must be allowlisted and the amount counts
///        as spent immediately (the spender could otherwise drain the
///        allowance off-chain without the module ever seeing a transfer).
///        `increaseAllowance` is treated like `approve`.
///        Any other calldata to an allowlisted target passes the ETH value
///        check only — BUT after the call the module charges any decrease
///        in a capped token's Safe balance against the daily cap
///        (balance-delta accounting, H-01 fix Nov 22, 2026): a call to an
///        allowlisted contract that pulls tokens via `transferFrom` can no
///        longer move funds without the cap seeing it. A decrease the agent
///        already paid for (an approval granted through the module earlier
///        the same day) is not charged twice; an allowance the owner
///        granted directly has no such pre-payment and is charged in full
///        on pull. A revert on the post-call charge rolls the whole call
///        back, so the tokens never leave.
///      - Balance-delta tracking covers the key's capped tokens only
///        (policyTokens). A token with NO cap set is not tracked: the
///        owner must not grant an allowance to an allowlisted pull-target
///        for a token without a cap, and must revoke such allowances
///        before enabling an agent key (see the wizard UI). Direct
///        transfers of an uncapped token are still denied (cap 0).
///      - Day = block.timestamp / 1 days (UTC boundary). Caps roll over
///        automatically at the boundary.
///      - Active-hours window uses UTC hour = (block.timestamp / 3600) % 24.
///        startHour == endHour means "always" (0/0 is the same). Overnight
///        windows (e.g. 22 -> 06) are supported.
///      - The module holds no funds and cannot call other contracts' admin
///        functions. Blast radius of a module bug is one wallet's funds.
///      - Contracts were reviewed by Warden (Polypad's in-house agent
///        audit team) Nov 22, 2026 — Internal Review, 0 Critical / 1 High
///        / 2 Medium / 5 Low / 3 Informational; the High + Mediums were
///        fixed in the fix round that followed (see git history).
///        See the repo SECURITY.md.
contract PolypadSessionKeyModuleV3 is ReentrancyGuard {
    /// @notice Sentinel address used as prevOwner for a single-owner Safe.
    address internal constant SENTINEL_OWNERS = address(0x1);

    /// @notice ERC-4337 v0.7 EntryPoint on Robinhood Chain. Forbidden as a
    ///         target (review round 2): an allowlisted EntryPoint would let
    ///         the key call `withdrawTo(attacker, amount)` on the Safe's
    ///         EntryPoint deposit with no cap or charge.
    address internal constant ENTRYPOINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    /// @notice Timelock for backup-key owner rotation (2 days, matching the
    ///         fund two-day wait language). Unchanged from v1.
    uint256 public constant ROTATION_TIMELOCK = 2 days;

    /// @notice Per-token spending cap: the DAILY cap only (decision 5).
    struct DailyCap {
        uint256 daily;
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
    /// @notice safe => the current agent key (single key per wallet in v2).
    mapping(address => address) public agentKeyOf;
    /// @notice safe => key => token => daily cap. token == address(0) is ETH.
    mapping(address => mapping(address => mapping(address => DailyCap))) public tokenCaps;
    /// @notice safe => key => tokens that have caps set (for rotation copy).
    mapping(address => mapping(address => address[])) public policyTokens;
    /// @notice safe => key => token => true once the token is in policyTokens.
    mapping(address => mapping(address => mapping(address => bool))) internal _hasTokenCap;
    /// @notice safe => key => token => day index => spent.
    mapping(address => mapping(address => mapping(address => mapping(uint256 => uint256)))) public spentDaily;
    /// @notice safe => target => allowlisted.
    mapping(address => mapping(address => bool)) public allowedTargets;
    /// @notice safe => frozen.
    mapping(address => bool) public frozen;
    /// @notice safe => backup key (recovery only).
    mapping(address => address) public backupKey;
    /// @notice Amount of a token's allowance to a spender that this key has
    ///         already paid daily cap for (via approve / increaseAllowance
    ///         through the module), and the day it was paid. A later pull
    ///         through that spender is first offset against this pre-payment
    ///         (same day only) so the same movement is never charged twice;
    ///         an allowance the owner granted directly (never through the
    ///         module) has no pre-payment and is charged in full on pull.
    ///         H-01 fix (Nov 22, 2026).
    struct PrepaidAllowance {
        uint256 amount;
        uint256 day;
    }

    /// @notice safe => pending owner rotation.
    mapping(address => PendingRotation) public pendingRotations;
    /// @notice safe => key => token => spender => pre-paid allowance.
    mapping(address => mapping(address => mapping(address => mapping(address => PrepaidAllowance)))) public
        prepaidAllowance;

    // ---- Events ----

    event KeyPolicySet(
        address indexed safe, address indexed key, uint256 expiry, uint8 startHour, uint8 endHour
    );
    event TokenCapsSet(
        address indexed safe, address indexed key, address indexed token, uint256 daily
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
    /// @notice Emitted when the balance-delta loop (H-01 fix) charges a
    ///         pull the pre-charge did not see. The Executed event only
    ///         carries the movement visible in calldata, so a pull through
    ///         an allowlisted target would otherwise be invisible to
    ///         event readers (receipts, indexers). `amount` is the net
    ///         charge after any same-day pre-payment offset: a pull fully
    ///         covered by a pre-payment was already reported by the
    ///         approve call's Executed event, so no event is emitted for
    ///         it and totals do not double-count. (I-04 fix.)
    event DeltaCharged(
        address indexed safe, address indexed key, address indexed token, uint256 amount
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
    /// @notice V3: the calldata selector is not permitted for the agent key.
    error SelectorForbidden(bytes4 selector);
    /// @notice V3: the spender allowance could not be read or exceeds what was charged.
    error AllowanceCheckFailed();

    // ---- Modifiers ----

    /// @notice Only the Safe itself may call admin functions (i.e. the call
    ///         arrives via a Safe execTransaction signed by the owner, or via
    ///         an enabled module acting for the Safe).
    modifier onlySafe(address safe) {
        if (msg.sender != safe) revert NotSafe();
        _;
    }

    // ---- Admin (owner only, via the Safe) ----

    /// @notice Set (or update) a key's policy: expiry + active-hours window.
    ///         Also records the key as the wallet's current agent key.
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
        agentKeyOf[safe] = key;
        emit KeyPolicySet(safe, key, expiry, startHour, endHour);
    }

    /// @notice Set the per-token DAILY cap for a key. Caps are in raw token
    ///         units; token == address(0) means ETH (wei). A cap of 0 means
    ///         "not allowed" for that token. There is no per-payment cap in
    ///         v2: a single payment may be up to the full daily cap.
    function setTokenCaps(
        address safe,
        address key,
        address token,
        DailyCap calldata caps
    ) external onlySafe(safe) {
        if (key == address(0)) revert ZeroKey();
        if (!_hasTokenCap[safe][key][token]) {
            _hasTokenCap[safe][key][token] = true;
            policyTokens[safe][key].push(token);
        }
        tokenCaps[safe][key][token] = caps;
        emit TokenCapsSet(safe, key, token, caps.daily);
    }

    /// @notice Allowlist (or remove) a target contract for a Safe.
    function setAllowedTarget(address safe, address target, bool allowed) external onlySafe(safe) {
        if (target == address(0) || target == address(this) || target == safe || target == ENTRYPOINT_V07) {
            revert TargetForbidden();
        }
        // V3 (review N4): an enabled Safe module must never be a target: the
        // key could otherwise call that module's admin functions with
        // msg.sender == the Safe (e.g. rewrite V2's policy). Removal is
        // always allowed so the owner can clean up.
        if (allowed && ISafeForModuleV3(safe).isModuleEnabled(target)) revert TargetForbidden();
        allowedTargets[safe][target] = allowed;
        emit AllowedTargetSet(safe, target, allowed);
    }

    /// @notice Revoke an agent key immediately. Spent history is left in
    ///         place (harmless: the key can never execute again).
    function revokeKey(address safe, address key) external onlySafe(safe) {
        delete policies[safe][key];
        if (agentKeyOf[safe] == key) delete agentKeyOf[safe];
        emit KeyRevoked(safe, key);
    }

    /// @notice Replace an agent key. The wallet address, registration and
    ///         score are untouched; policy, caps and allowlist carry over.
    ///         Spent counters restart for the new key (it has no history).
    ///         A token the new key already has a cap for (set by direct
    ///         Safe transaction before the rotation) keeps its own cap
    ///         value and is listed once — the value copy and the push both
    ///         skip tokens the new key already has a cap for (L-06 fix,
    ///         I-06 fix). Other tokens inherit the old key's cap values.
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
        agentKeyOf[safe] = newKey;
        address[] storage tokens = policyTokens[safe][oldKey];
        for (uint256 i = 0; i < tokens.length; i++) {
            address token = tokens[i];
            if (!_hasTokenCap[safe][newKey][token]) {
                tokenCaps[safe][newKey][token] = tokenCaps[safe][oldKey][token];
                _hasTokenCap[safe][newKey][token] = true;
                policyTokens[safe][newKey].push(token);
            }
            _hasTokenCap[safe][oldKey][token] = false;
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
    ///         Only single-owner wallets are supported; the current sole
    ///         owner is replaced. Completes only after ROTATION_TIMELOCK.
    function initiateOwnerRotation(address safe, address newOwner) external {
        if (msg.sender != backupKey[safe] || backupKey[safe] == address(0)) revert NotBackupKey();
        if (newOwner == address(0)) revert ZeroAddress();
        if (pendingRotations[safe].exists) revert RotationAlreadyPending();
        address[] memory owners = ISafeForModuleV3(safe).getOwners();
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
        bool success = ISafeForModuleV3(safe).execTransactionFromModule(safe, 0, data, EnumOperationV3.Call);
        if (!success) revert ModuleCallFailed();
        emit RotationCompleted(safe, pending.oldOwner, pending.newOwner);
    }

    // ---- Agent execution ----

    /// @notice Execute a transaction from the Safe as the agent key, if it
    ///         passes the key's policy. DIRECT path: the agent key calls
    ///         this function itself (msg.sender == key).
    function execute(
        address safe,
        address to,
        uint256 value,
        bytes calldata data,
        EnumOperationV3 operation
    ) external nonReentrant {
        _execute(safe, msg.sender, to, value, data, operation);
    }

    /// @notice Execute a transaction from the Safe as the agent key, if it
    ///         passes the key's policy. ERC-4337 path: called via the Safe
    ///         (the PolypadAgent4337Module validated the agent key's
    ///         signature on the UserOp first, then ran this through
    ///         execTransactionFromModule). `key` is an explicit parameter
    ///         because msg.sender here is the Safe, not the agent key.
    ///         The full policy is re-enforced here; the 4337 module's
    ///         validation-time checks are fail-fast only.
    function executeVia4337(
        address safe,
        address key,
        address to,
        uint256 value,
        bytes calldata data,
        EnumOperationV3 operation
    ) external nonReentrant onlySafe(safe) {
        _execute(safe, key, to, value, data, operation);
    }

    /// @dev Scratch state for one _execute call, kept in a single memory
    ///      struct so _execute stays within the 16-slot stack limit of the
    ///      legacy codegen (the full test build compiles this file with
    ///      solc 0.8.24, where a flat _execute overflows the stack).
    ///      Fields are filled by the helpers below, never all live as
    ///      separate locals in _execute.
    struct ExecState {
        address[] trackedTokens;
        uint256[] balancesBefore;
        bool[] trackedOk;
        uint256 day;
        address chargedToken;
        uint256 chargedAmount;
        // V3 post-call allowance check (0 = no check).
        bool checkAllowance;
        address allowanceSpender;
        uint256 maxAllowanceAfter;
    }

    function _execute(
        address safe,
        address key,
        address to,
        uint256 value,
        bytes calldata data,
        EnumOperationV3 operation
    ) internal {
        {
            KeyPolicy memory policy = policies[safe][key];
            if (!policy.exists) revert NoPolicy();
            if (block.timestamp > policy.expiry) revert KeyExpired();
            if (frozen[safe]) revert WalletFrozen();
            if (!_inActiveWindow(policy)) revert OutsideActiveHours();
        }
        if (operation != EnumOperationV3.Call) revert DelegateCallForbidden();
        if (to == address(this) || to == safe || to == ENTRYPOINT_V07) revert TargetForbidden();
        if (!allowedTargets[safe][to]) revert TargetNotAllowed();
        // V3 (H1 fix): selector gate before any accounting.
        _checkSelector(safe, key, to, data);
        // V3 (review N4): re-checked at execution time, in case the target
        // was enabled as a module after it was allowlisted.
        if (ISafeForModuleV3(safe).isModuleEnabled(to)) revert TargetForbidden();

        // H-01 fix: pre-charge the movement visible in calldata (see
        // _preCharge), snapshot the Safe's balances of the key's capped
        // ERC20 tokens BEFORE the call (see _snapshotBalances), run the
        // call, then charge any remaining decrease (see _chargeDelta).
        // The pre-charge makes no external calls (storage writes only),
        // so it may run before the snapshot; what matters is that the
        // snapshot precedes the external call. The body is split into
        // helpers because a single _execute overflows the stack
        // ("stack too deep"); behaviour is identical to the inline
        // version.
        ExecState memory st;
        st.day = block.timestamp / 1 days;
        (address token, uint256 amount, address chargedToken, uint256 chargedAmount) =
            _preCharge(safe, key, to, value, data, st.day);
        st.chargedToken = chargedToken;
        st.chargedAmount = chargedAmount;
        _snapshotBalances(safe, key, st);
        _prepareAllowanceCheck(safe, to, data, st);

        bool success = ISafeForModuleV3(safe).execTransactionFromModule(to, value, data, EnumOperationV3.Call);
        if (!success) revert ModuleCallFailed();

        _chargeDelta(safe, key, to, st);
        _verifyAllowance(safe, to, st);

        emit Executed(safe, key, to, token, amount, value);
    }

    /// @notice Snapshot the Safe's balances of the key's capped ERC20
    ///         tokens into `st`. A call to an allowlisted target can pull
    ///         tokens via transferFrom without the module ever seeing the
    ///         movement in calldata, so any decrease is charged against the
    ///         daily cap after the call (see _chargeDelta). The token list
    ///         is copied to memory: the call itself cannot change it (only
    ///         admin functions do, and the agent cannot call those). A
    ///         balanceOf that reverts (broken token) is skipped for that
    ///         token rather than bricking the wallet; the pre-charge still
    ///         applies to known selectors.
    function _snapshotBalances(address safe, address key, ExecState memory st) internal view {
        st.trackedTokens = policyTokens[safe][key];
        st.balancesBefore = new uint256[](st.trackedTokens.length);
        st.trackedOk = new bool[](st.trackedTokens.length);
        for (uint256 i = 0; i < st.trackedTokens.length; i++) {
            if (st.trackedTokens[i] == address(0)) continue; // ETH has no pull path
            (st.trackedOk[i], st.balancesBefore[i]) = _safeBalanceOf(st.trackedTokens[i], safe);
        }
    }

    /// @notice Charge the token movement visible in calldata against the
    ///         DAILY cap BEFORE the external call. Returns (token, amount)
    ///         for the Executed event plus (chargedToken, chargedAmount) —
    ///         the movement the pre-charge already covered, so the delta
    ///         loop does not charge it a second time.
    function _preCharge(address safe, address key, address to, uint256 value, bytes calldata data, uint256 day)
        internal
        returns (address token, uint256 amount, address chargedToken, uint256 chargedAmount)
    {
        if (value > 0) {
            _charge(safe, key, address(0), value);
        }
        if (data.length < 4) return (address(0), 0, address(0), 0);
        bytes4 selector = bytes4(data[:4]);
        if (selector == 0xa9059cbb) {
            // ERC20 transfer(address,uint256)
            (, uint256 transferAmount) = abi.decode(data[4:], (address, uint256));
            _charge(safe, key, to, transferAmount);
            return (to, transferAmount, to, transferAmount);
        } else if (selector == 0x23b872dd) {
            // ERC20 transferFrom(address,address,uint256) — only the
            // Safe's own funds may move.
            (address from,, uint256 transferAmount) = abi.decode(data[4:], (address, address, uint256));
            if (from != safe) revert TargetForbidden();
            _charge(safe, key, to, transferAmount);
            return (to, transferAmount, to, transferAmount);
        } else if (selector == 0x095ea7b3) {
            // ERC20 approve(address,uint256) — spender must be
            // allowlisted, amount counts as spent immediately (see
            // contract docs). The approval is recorded as a
            // pre-payment: a later pull through this spender is
            // offset against it (same day only) instead of being
            // charged twice (see _recordApprove).
            (address spender, uint256 approveAmount) = abi.decode(data[4:], (address, uint256));
            _recordApprove(safe, key, to, spender, approveAmount, day);
            return (to, approveAmount, to, approveAmount);
        } else if (selector == 0x39509351) {
            // ERC20 increaseAllowance(address,uint256) — grants
            // spending power like approve, so the spender must be
            // allowlisted and the added amount counts as spent
            // immediately. The pre-payment grows by the added amount
            // (see _recordIncrease).
            (address spender, uint256 addedAmount) = abi.decode(data[4:], (address, uint256));
            _recordIncrease(safe, key, to, spender, addedAmount, day);
            return (to, addedAmount, to, addedAmount);
        } else if (selector == 0xa457c2d7) {
            // ERC20 decreaseAllowance(address,uint256) — removes
            // spending power, so it is not charged and the spender
            // need not be allowlisted (the agent may clean up stale
            // approvals). The pre-payment shrinks to match
            // (see _recordDecrease).
            (address spender, uint256 subAmount) = abi.decode(data[4:], (address, uint256));
            _recordDecrease(safe, key, to, spender, subAmount, day);
            return (to, subAmount, to, 0);
        }
        return (address(0), 0, address(0), 0);
    }

    /// @notice Approve bookkeeping, split out of _preCharge so the
    ///         4-level prepaidAllowance write does not overflow the
    ///         legacy codegen's stack inside _preCharge.
    function _recordApprove(address safe, address key, address token, address spender, uint256 amount, uint256 day)
        internal
    {
        if (!allowedTargets[safe][spender]) revert TargetNotAllowed();
        _charge(safe, key, token, amount);
        prepaidAllowance[safe][key][token][spender] = PrepaidAllowance({amount: amount, day: day});
    }

    /// @notice increaseAllowance bookkeeping, split out of _preCharge
    ///         for the same reason as _recordApprove.
    function _recordIncrease(address safe, address key, address token, address spender, uint256 amount, uint256 day)
        internal
    {
        if (!allowedTargets[safe][spender]) revert TargetNotAllowed();
        _charge(safe, key, token, amount);
        PrepaidAllowance storage prepaid = prepaidAllowance[safe][key][token][spender];
        if (prepaid.day != day) {
            prepaid.amount = amount;
            prepaid.day = day;
        } else {
            prepaid.amount += amount;
        }
    }

    /// @notice decreaseAllowance bookkeeping, split out of _preCharge
    ///         for the same reason as _recordApprove.
    function _recordDecrease(address safe, address key, address token, address spender, uint256 amount, uint256 day)
        internal
    {
        PrepaidAllowance storage prepaid = prepaidAllowance[safe][key][token][spender];
        if (prepaid.day == day && prepaid.amount > amount) {
            prepaid.amount -= amount;
        } else if (prepaid.day == day) {
            prepaid.amount = 0;
        }
    }

    /// @notice Balance-delta accounting (H-01 fix): charge any decrease in
    ///         a tracked token's balance that the pre-charge did not
    ///         already cover. A decrease the module did not pre-charge is a
    ///         pull (or other uninspected movement) through an allowlisted
    ///         target. The charge is offset by any same-day pre-payment for
    ///         this pull's allowance; an owner-granted allowance has no
    ///         pre-payment and is charged in full. A revert here rolls the
    ///         whole call back, so the tokens never leave.
    function _chargeDelta(address safe, address key, address to, ExecState memory st) internal {
        for (uint256 i = 0; i < st.trackedTokens.length; i++) {
            address trackedToken = st.trackedTokens[i];
            if (trackedToken == address(0) || !st.trackedOk[i]) continue;
            (bool ok, uint256 balAfter) = _safeBalanceOf(trackedToken, safe);
            if (!ok || balAfter >= st.balancesBefore[i]) continue;
            uint256 decrease = st.balancesBefore[i] - balAfter;
            uint256 alreadyCharged = (trackedToken == st.chargedToken) ? st.chargedAmount : 0;
            if (decrease <= alreadyCharged) continue;
            uint256 chargeable = decrease - alreadyCharged;
            uint256 prePaid = _consumePrepaid(safe, key, trackedToken, to, chargeable, st.day);
            if (chargeable > prePaid) {
                uint256 netCharge = chargeable - prePaid;
                _charge(safe, key, trackedToken, netCharge);
                emit DeltaCharged(safe, key, trackedToken, netCharge);
            }
        }
    }

    /// @notice Consume a same-day pre-payment for a pull (see
    ///         _recordApprove): returns how much of `chargeable` the
    ///         pre-payment covers, and shrinks the stored pre-payment.
    ///         Split out of _chargeDelta so the 4-level
    ///         prepaidAllowance access does not overflow the legacy
    ///         codegen's stack inside the delta loop.
    function _consumePrepaid(address safe, address key, address token, address spender, uint256 chargeable, uint256 day)
        internal
        returns (uint256 prePaid)
    {
        PrepaidAllowance storage prepaid = prepaidAllowance[safe][key][token][spender];
        if (prepaid.day == day && prepaid.amount > 0) {
            prePaid = chargeable < prepaid.amount ? chargeable : prepaid.amount;
            prepaid.amount -= prePaid;
        }
    }
    // ---- V3 selector policy (H1 fix) ----

    /// @notice True for selectors the agent key may never send to ANY
    ///         target: allowance / operator grants the module cannot
    ///         meter, signature-based approvals, and batch wrappers that
    ///         could hide such a call (a token's own `multicall`
    ///         delegatecalls itself, keeping msg.sender == the Safe).
    function isForbiddenSelector(bytes4 selector) public pure returns (bool) {
        return
            // Non-standard ERC-20 allowance setters (Paxos / USDG, others)
            selector == 0xd73dd623 // increaseApproval(address,uint256)
            || selector == 0x66188463 // decreaseApproval(address,uint256)
            || selector == 0x426a8493 // approve(address,uint256,uint256) (CAS approve / ERC-6909)
            // Signature-based approvals
            || selector == 0xd505accf // permit (EIP-2612)
            || selector == 0x8fcbaf0c // permit (DAI-style)
            || selector == 0x9fd5a6cf // permit (bytes signature, EIP-1271 style)
            // Permit2 allowance setters
            || selector == 0x87517c45 // Permit2 approve(address,address,uint160,uint48)
            || selector == 0x2b67b570 // Permit2 permit (single)
            || selector == 0x2a2d80d1 // Permit2 permit (batch)
            // Operator / delegation grants
            || selector == 0xa22cb465 // setApprovalForAll(address,bool) (ERC-721 / ERC-1155)
            || selector == 0x558a7297 // setOperator(address,bool) (ERC-6909)
            || selector == 0x959b8c3f // authorizeOperator(address) (ERC-777)
            || selector == 0xc04a8a10 // approveDelegation(address,uint256) (credit delegation)
            || selector == 0x3177029f // approveAndCall(address,uint256) (ERC-1363)
            || selector == 0xcae9ca51 // approveAndCall(address,uint256,bytes)
            // Batch wrappers that can carry any of the above
            || selector == 0xac9650d8 // multicall(bytes[])
            || selector == 0x5ae401dc // multicall(uint256,bytes[])
            || selector == 0x1f0464d1 // multicall(bytes32,bytes[])
            || selector == 0x252dba42 // aggregate((address,bytes)[])
            || selector == 0x82ad56cb // aggregate3((address,bool,bytes)[])
            || selector == 0x174dea71 // aggregate3Value((address,bool,uint256,bytes)[])
            || selector == 0xbce38bd7 // tryAggregate(bool,(address,bytes)[])
            || selector == 0x399542e9 // tryBlockAndAggregate(bool,(address,bytes)[])
            || selector == 0xc3077fa9 // blockAndAggregate((address,bytes)[])
            || selector == 0xd2423b51 // batch(bytes[],bool)
            || selector == 0x8d80ff0a // multiSend(bytes)
            // Unmetered token movements (review N2, partial): these move
            // Safe-held assets on targets the cap cannot see (NFTs,
            // multi-tokens, Permit2-held allowances, ERC-777/1363 hooks).
            // On capped tokens strict mode already rejects them.
            || selector == 0x42842e0e // safeTransferFrom(address,address,uint256) (ERC-721)
            || selector == 0xb88d4fde // safeTransferFrom(address,address,uint256,bytes) (ERC-721)
            || selector == 0xf242432a // safeTransferFrom(address,address,uint256,uint256,bytes) (ERC-1155)
            || selector == 0x2eb2c2d6 // safeBatchTransferFrom (ERC-1155)
            || selector == 0x36c78516 // Permit2 transferFrom(address,address,uint160,address)
            || selector == 0x0d58b1db // Permit2 transferFrom((address,address,uint160,address)[])
            || selector == 0x30f28b7a // Permit2 permitTransferFrom
            || selector == 0x095bcdb6 // transfer(address,uint256,uint256) (ERC-6909)
            || selector == 0xfe99049a // transferFrom(address,address,uint256,uint256) (ERC-6909)
            || selector == 0x9bd9bbc6 // send(address,uint256,bytes) (ERC-777)
            || selector == 0x62ad1b83 // operatorSend (ERC-777)
            || selector == 0x1296ee62 // transferAndCall(address,uint256) (ERC-1363)
            || selector == 0x4000aea0 // transferAndCall(address,uint256,bytes) (ERC-1363 / ERC-677)
            || selector == 0xd8fbe994 // transferFromAndCall(address,address,uint256) (ERC-1363)
            || selector == 0xc1d34b89; // transferFromAndCall(address,address,uint256,bytes) (ERC-1363)
    }

    /// @notice True for the only selectors accepted when the target is a
    ///         token this key has a cap for (strict mode).
    function isAllowedTokenSelector(bytes4 selector) public pure returns (bool) {
        return selector == 0xa9059cbb // transfer
            || selector == 0x23b872dd // transferFrom
            || selector == 0x095ea7b3 // approve
            || selector == 0x39509351 // increaseAllowance
            || selector == 0xa457c2d7; // decreaseAllowance
    }

    /// @notice Selector gate: global deny-list for every target, plus
    ///         strict allow-list when the target is a capped token for
    ///         this key. Empty or short calldata to a capped token reverts.
    function _checkSelector(address safe, address key, address to, bytes calldata data) internal view {
        bool cappedToken = _hasTokenCap[safe][key][to];
        if (data.length < 4) {
            if (cappedToken) revert SelectorForbidden(bytes4(0));
            return;
        }
        bytes4 selector = bytes4(data[:4]);
        if (isForbiddenSelector(selector)) revert SelectorForbidden(selector);
        if (cappedToken && !isAllowedTokenSelector(selector)) revert SelectorForbidden(selector);
        // V3 (review N2, partial): the parsed value-moving selectors
        // (transfer / transferFrom / approve / increaseAllowance) are only
        // accepted on a target with a NON-ZERO cap. V2 let them through on
        // an uncapped target when the amount was 0, which for an ERC-721
        // means tokenId 0 (transferFrom / approve of NFT #0, uncharged).
        // decreaseAllowance stays open so the key can revoke spenders.
        if (
            selector != 0xa457c2d7 && isAllowedTokenSelector(selector)
                && tokenCaps[safe][key][to].daily == 0
        ) revert SelectorForbidden(selector);
    }

    /// @notice For the parsed allowance paths, record the spender and the
    ///         highest allowance the module has accounted for, so the
    ///         post-call check can confirm the token did what the module
    ///         charged for (and nothing more).
    function _prepareAllowanceCheck(address safe, address to, bytes calldata data, ExecState memory st)
        internal
        view
    {
        if (data.length < 68) return;
        bytes4 selector = bytes4(data[:4]);
        if (selector != 0x095ea7b3 && selector != 0x39509351 && selector != 0xa457c2d7) return;
        (address spender, uint256 amount) = abi.decode(data[4:68], (address, uint256));
        st.checkAllowance = true;
        st.allowanceSpender = spender;
        if (selector == 0x095ea7b3) {
            st.maxAllowanceAfter = amount;
            return;
        }
        (bool ok, uint256 before) = _safeAllowance(to, safe, spender);
        if (!ok) revert AllowanceCheckFailed();
        if (selector == 0x39509351) {
            st.maxAllowanceAfter = type(uint256).max - before < amount ? type(uint256).max : before + amount;
        } else {
            st.maxAllowanceAfter = before;
        }
    }

    /// @notice Post-call allowance check (fail-closed).
    function _verifyAllowance(address safe, address to, ExecState memory st) internal view {
        if (!st.checkAllowance) return;
        (bool ok, uint256 afterAllowance) = _safeAllowance(to, safe, st.allowanceSpender);
        if (!ok || afterAllowance > st.maxAllowanceAfter) revert AllowanceCheckFailed();
    }

    function _safeAllowance(address token, address owner, address spender)
        internal
        view
        returns (bool ok, uint256 value)
    {
        (bool success, bytes memory ret) =
            token.staticcall(abi.encodeWithSignature("allowance(address,address)", owner, spender));
        if (!success || ret.length < 32) return (false, 0);
        return (true, abi.decode(ret, (uint256)));
    }

    /// @notice Read a token balance without reverting: returns (false, 0)
    ///         if the call fails or returns short data (broken token).
    ///         The delta loop skips such a token instead of bricking the
    ///         wallet; known-selector pre-charges still apply.
    function _safeBalanceOf(address token, address account) internal view returns (bool ok, uint256 bal) {
        (bool success, bytes memory data) =
            token.staticcall(abi.encodeWithSignature("balanceOf(address)", account));
        if (!success || data.length < 32) return (false, 0);
        return (true, abi.decode(data, (uint256)));
    }

    // ---- Views ----

    /// @notice Spent amount for a key/token in the current day window.
    function getSpent(address safe, address key, address token)
        external
        view
        returns (uint256 dailySpent, uint256 day)
    {
        day = block.timestamp / 1 days;
        dailySpent = spentDaily[safe][key][token][day];
    }

    /// @notice Tokens with caps set for a key (used by the frontend to list
    ///         the policy, and by rotateKey to copy caps).
    function getPolicyTokens(address safe, address key) external view returns (address[] memory) {
        return policyTokens[safe][key];
    }

    function getPolicy(address safe, address key) external view returns (KeyPolicy memory) {
        return policies[safe][key];
    }

    function getTokenCaps(address safe, address key, address token) external view returns (DailyCap memory) {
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

    /// @notice Check amount against the DAILY cap only (decision 5: the
    ///         daily cap is the only bound — a single payment may be up to
    ///         the full daily cap) and record it as spent. A zero amount
    ///         never charges anything.
    function _charge(address safe, address key, address token, uint256 amount) internal {
        if (amount == 0) return;
        DailyCap memory caps = tokenCaps[safe][key][token];
        uint256 day = block.timestamp / 1 days;
        if (spentDaily[safe][key][token][day] + amount > caps.daily) revert CapExceeded();
        spentDaily[safe][key][token][day] += amount;
    }
}
