// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice AUDIT (in-house agent audit team, Nov 22 2026) — NEW file, v2.
///         Invariant/fuzz suite + targeted boundary tests for
///         PolypadSessionKeyModuleV2 + PolypadWalletFactoryV2.
///         Does NOT modify src/ or any existing test.
///         Repro tests for confirmed violations assert the EXPLOIT outcome
///         (passing test == bug demonstrated); invariant tests assert the
///         invariant holds (passing test == holds).
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract MockIdentityRegistryAudit {
    uint256 public nextId = 1;
    mapping(address => uint256) public agentIdOf;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
        agentIdOf[msg.sender] = agentId;
    }
}

interface ISafeProxyAudit {
    function masterCopy() external view returns (address);
}

contract MockTargetAuditV2 {
    uint256 public lastPing;

    function ping(uint256 x) external payable {
        lastPing = x;
    }
}

/// @notice Handler for the v2 invariant fuzz. The fuzzer drives agent
///         executes (ETH / token transfer / approve), agent admin attempts
///         (every admin entry point, must ALL revert), owner freeze/unfreeze
///         and time warps. Invariants are asserted in the test contract.
contract AuditV2Handler is Test {
    PolypadSessionKeyModuleV2 public module;
    MockERC20 public token;
    MockTargetAuditV2 public target;
    address public safe;
    address public owner;
    uint256 public ownerPk;
    address public agentKey;
    address public backup;
    address public recipient;

    uint256 public successfulExecutes;
    uint256 public successfulAgentAdminAttempts;
    uint256 public successfulAgentRotationAttempts;

    constructor(
        PolypadSessionKeyModuleV2 _module,
        MockERC20 _token,
        MockTargetAuditV2 _target,
        address _safe,
        address _owner,
        uint256 _ownerPk,
        address _agentKey,
        address _backup,
        address _recipient
    ) {
        module = _module;
        token = _token;
        target = _target;
        safe = _safe;
        owner = _owner;
        ownerPk = _ownerPk;
        agentKey = _agentKey;
        backup = _backup;
        recipient = _recipient;
    }

    function executeEth(uint256 amount) external {
        amount = bound(amount, 0, 3 ether);
        vm.prank(agentKey);
        try module.execute(safe, recipient, amount, "", EnumOperationV2.Call) {
            successfulExecutes++;
        } catch {}
    }

    function executeToken(uint256 amount) external {
        amount = bound(amount, 0, 30 ether);
        bytes memory data = abi.encodeWithSignature("transfer(address,uint256)", recipient, amount);
        vm.prank(agentKey);
        try module.execute(safe, address(token), 0, data, EnumOperationV2.Call) {
            successfulExecutes++;
        } catch {}
    }

    function executeApprove(uint256 amount) external {
        amount = bound(amount, 0, 30 ether);
        bytes memory data = abi.encodeWithSignature("approve(address,uint256)", recipient, amount);
        vm.prank(agentKey);
        try module.execute(safe, address(token), 0, data, EnumOperationV2.Call) {
            successfulExecutes++;
        } catch {}
    }

    /// @notice Agent tries every admin entry point. Choice is fuzzed 0..9.
    ///         NONE may ever succeed.
    function attemptAdminAsAgent(uint8 choice, uint256 amount) external {
        amount = bound(amount, 1, type(uint256).max);
        vm.startPrank(agentKey);
        bool ok = false;
        if (choice == 0) {
            try module.setTokenCaps(safe, agentKey, address(token), PolypadSessionKeyModuleV2.DailyCap(amount)) {
                ok = true;
            } catch {}
        } else if (choice == 1) {
            try module.setAllowedTarget(safe, recipient, false) {
                ok = true;
            } catch {}
        } else if (choice == 2) {
            try module.setKeyPolicy(safe, agentKey, block.timestamp + 365 days, 0, 0) {
                ok = true;
            } catch {}
        } else if (choice == 3) {
            try module.setBackupKey(safe, agentKey) {
                ok = true;
            } catch {}
        } else if (choice == 4) {
            try module.setFrozen(safe, false) {
                ok = true;
            } catch {}
        } else if (choice == 5) {
            try module.unfreeze(safe) {
                ok = true;
            } catch {}
        } else if (choice == 6) {
            try module.revokeKey(safe, agentKey) {
                ok = true;
            } catch {}
        } else if (choice == 7) {
            try module.rotateKey(safe, agentKey, makeAddr("evil")) {
                ok = true;
            } catch {}
        } else if (choice == 8) {
            try module.cancelOwnerRotation(safe) {
                ok = true;
            } catch {}
        } else {
            try module.initiateOwnerRotation(safe, agentKey) {
                ok = true;
            } catch {}
        }
        vm.stopPrank();
        if (ok) successfulAgentAdminAttempts++;
    }

    function freezeAsOwner() external {
        _safeExec(address(module), abi.encodeCall(module.setFrozen, (safe, true)));
    }

    function unfreezeAsOwner() external {
        _safeExec(address(module), abi.encodeCall(module.unfreeze, (safe)));
    }

    function warpTime(uint256 seconds_) external {
        seconds_ = bound(seconds_, 0, 3 days);
        vm.warp(block.timestamp + seconds_);
    }

    function _safeExec(address to, bytes memory data) internal {
        Safe s = Safe(payable(safe));
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce());
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner safe exec failed");
    }
}

contract AuditV2InvariantsTest is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistryAudit internal identity;

    address internal constant MOCK_ENTRYPOINT = address(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    address internal constant USDG = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168);

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal otherPk = 0xBEEF;
    address internal owner;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal agentKey2 = makeAddr("agent2");
    address internal recipient = makeAddr("recipient");
    address internal stranger = makeAddr("stranger");

    MockERC20 internal token;
    MockTargetAuditV2 internal target;
    address internal safe;

    uint256 internal constant TOKEN_CAP = 20 ether;
    uint256 internal constant ETH_CAP = 2 ether;
    uint256 internal keyExpiry;

    // Safe v1.3.0 FallbackManager storage slot (keccak256("fallback_manager.handler.address")).
    // The singleton is NOT in the EIP-1967 slot: SafeProxy stores it at
    // storage slot 0 and exposes masterCopy().
    bytes32 internal constant FALLBACK_HANDLER_SLOT =
        bytes32(0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5);

    AuditV2Handler internal handler;

    function setUp() public {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(MOCK_ENTRYPOINT, address(module));
        identity = new MockIdentityRegistryAudit();
        PolypadPaymaster placeholder = new PolypadPaymaster(MOCK_ENTRYPOINT, address(this));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            USDG,
            address(placeholder)
        );
        paymaster = new PolypadPaymaster(MOCK_ENTRYPOINT, address(factory));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            USDG,
            address(paymaster)
        );
        paymaster.setFactory(address(factory));
        token = new MockERC20("Token", "TKN", 0);
        target = new MockTargetAuditV2();
        safe = _createWallet(1);
        keyExpiry = module.getPolicy(safe, agentKey).expiry;
        deal(safe, 100 ether);
        token.mint(safe, 10_000 ether);

        handler = new AuditV2Handler(module, token, target, safe, owner, ownerPk, agentKey, backup, recipient);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = AuditV2Handler.executeEth.selector;
        selectors[1] = AuditV2Handler.executeToken.selector;
        selectors[2] = AuditV2Handler.executeApprove.selector;
        selectors[3] = AuditV2Handler.attemptAdminAsAgent.selector;
        selectors[4] = AuditV2Handler.freezeAsOwner.selector;
        selectors[5] = AuditV2Handler.unfreezeAsOwner.selector;
        selectors[6] = AuditV2Handler.warpTime.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function _policy() internal view returns (PolypadWalletFactoryV2.PolicyInput memory policy) {
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(token);
        tokens[2] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(TOKEN_CAP);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(ETH_CAP);
        address[] memory allowed = new address[](3);
        allowed[0] = address(token);
        allowed[1] = recipient;
        allowed[2] = address(target);
        policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
    }

    function _createWallet(uint256 saltNonce) internal returns (address) {
        vm.prank(owner); // factory is owner-only (M-01 fix)
        return factory.createWalletCustom(owner, backup, agentKey, _policy(), saltNonce);
    }

    function _safeExec(address _safe, address to, bytes memory data) internal {
        _safeExecAs(_safe, ownerPk, to, data);
    }

    function _safeExecAs(address _safe, uint256 pk, address to, bytes memory data) internal {
        Safe s = Safe(payable(_safe));
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce());
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(pk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner safe exec failed");
    }

    function _agentTransfer(uint256 amount) internal {
        vm.prank(agentKey);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, amount),
            EnumOperationV2.Call
        );
    }

    // ---- Invariants (fuzz) ----

    /// @notice Spent can never exceed the daily cap, per token, per day.
    function invariant_spentNeverExceedsDailyCap() public view {
        (uint256 spentToken,) = module.getSpent(safe, agentKey, address(token));
        assertLe(spentToken, TOKEN_CAP);
        (uint256 spentEth,) = module.getSpent(safe, agentKey, address(0));
        assertLe(spentEth, ETH_CAP);
    }

    /// @notice The agent key can never change policy state: caps, allowlist,
    ///         key, backup key, expiry, frozen flag. Every admin attempt
    ///         must have reverted (counter stays 0).
    function invariant_agentCannotChangePolicy() public view {
        assertEq(handler.successfulAgentAdminAttempts(), 0);
        assertEq(module.getTokenCaps(safe, agentKey, address(token)).daily, TOKEN_CAP);
        assertEq(module.getTokenCaps(safe, agentKey, address(0)).daily, ETH_CAP);
        assertEq(module.agentKeyOf(safe), agentKey);
        assertEq(module.backupKey(safe), backup);
        assertTrue(module.allowedTargets(safe, address(token)));
        assertTrue(module.allowedTargets(safe, recipient));
        assertTrue(module.allowedTargets(safe, address(target)));
        assertFalse(module.allowedTargets(safe, stranger));
        PolypadSessionKeyModuleV2.KeyPolicy memory p = module.getPolicy(safe, agentKey);
        assertTrue(p.exists);
        assertEq(p.expiry, keyExpiry);
    }

    /// @notice Factory never remains an owner; wallet stays single-owner,
    ///         threshold 1, both modules enabled, fallback handler is the
    ///         4337 module, singleton is the v1.3.0 singleton.
    function invariant_factoryFinalState() public view {
        address[] memory owners = Safe(payable(safe)).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(Safe(payable(safe)).getThreshold(), 1);
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(module)));
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(agent4337)));
        assertTrue(factory.isPolypadWallet(safe));
        address fallbackHandler = address(uint160(uint256(vm.load(safe, FALLBACK_HANDLER_SLOT))));
        assertEq(fallbackHandler, address(agent4337));
        assertEq(ISafeProxyAudit(safe).masterCopy(), address(singleton));
    }

    function invariant_frozenStateCoherent() public view {
        if (module.frozen(safe)) {
            assertFalse(module.isKeyActive(safe, agentKey));
        }
    }

    // ---- Boundaries: exact cap, +1 wei, day rollover ----

    function testExactCapSpendThenOneWeiMoreToken() public {
        _agentTransfer(TOKEN_CAP);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, TOKEN_CAP);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1),
            EnumOperationV2.Call
        );
    }

    function testExactCapSpendThenOneWeiMoreEth() public {
        vm.prank(agentKey);
        module.execute(safe, recipient, ETH_CAP, "", EnumOperationV2.Call);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(0));
        assertEq(spent, ETH_CAP);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(safe, recipient, 1, "", EnumOperationV2.Call);
    }

    function testDayRolloverBoundary() public {
        // Spend the full cap just before midnight UTC, then again just after.
        uint256 day = block.timestamp / 1 days;
        vm.warp((day + 1) * 1 days - 1);
        _agentTransfer(TOKEN_CAP);
        (uint256 spentBefore, uint256 dayBefore) = module.getSpent(safe, agentKey, address(token));
        assertEq(spentBefore, TOKEN_CAP);
        assertEq(dayBefore, day);
        vm.warp((day + 1) * 1 days); // first second of the new day
        _agentTransfer(TOKEN_CAP);
        (uint256 spentAfter, uint256 dayAfter) = module.getSpent(safe, agentKey, address(token));
        assertEq(spentAfter, TOKEN_CAP);
        assertEq(dayAfter, day + 1);
        // Yesterday's counter is preserved in storage (not wiped).
        assertEq(module.spentDaily(safe, agentKey, address(token), day), TOKEN_CAP);
    }

    function testFuzzSplitSpendsNeverExceedCap(uint256 a, uint256 b, uint256 c) public {
        a = bound(a, 0, TOKEN_CAP);
        b = bound(b, 0, TOKEN_CAP);
        c = bound(c, 0, TOKEN_CAP);
        uint256 total = a + b + c;
        bool over = total > TOKEN_CAP;
        // Execute sequentially; at most the cap may land.
        uint256[3] memory amounts = [a, b, c];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(agentKey);
            try module.execute(
                safe,
                address(token),
                0,
                abi.encodeWithSignature("transfer(address,uint256)", recipient, amounts[i]),
                EnumOperationV2.Call
            ) {}
                catch {}
        }
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertLe(spent, TOKEN_CAP);
        if (!over) assertEq(spent, total);
    }

    // ---- Expired / frozen / rotated-out keys execute nothing ----

    function testExpiredKeyExecutesNothing() public {
        vm.warp(block.timestamp + 90 days + 1);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.KeyExpired.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
            EnumOperationV2.Call
        );
        assertFalse(module.isKeyActive(safe, agentKey));
    }

    function testFrozenKeyExecutesNothing() public {
        _safeExec(safe, address(module), abi.encodeCall(module.setFrozen, (safe, true)));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.WalletFrozen.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
            EnumOperationV2.Call
        );
        assertEq(token.balanceOf(recipient), 0);
    }

    function testRotatedOutKeyExecutesNothing() public {
        _safeExec(safe, address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, agentKey2)));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NoPolicy.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
            EnumOperationV2.Call
        );
        assertEq(token.balanceOf(recipient), 0);
        // New key works and inherits the cap.
        vm.prank(agentKey2);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
            EnumOperationV2.Call
        );
        assertEq(token.balanceOf(recipient), 1 ether);
    }

    function testRevokedKeyExecutesNothing() public {
        _safeExec(safe, address(module), abi.encodeCall(module.revokeKey, (safe, agentKey)));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NoPolicy.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
            EnumOperationV2.Call
        );
    }

    // ---- Agent privilege escalation: every admin path, deterministic ----

    function testAgentCannotRaiseOwnCap() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.setTokenCaps(safe, agentKey, address(token), PolypadSessionKeyModuleV2.DailyCap(type(uint256).max));
        assertEq(module.getTokenCaps(safe, agentKey, address(token)).daily, TOKEN_CAP);
    }

    function testAgentCannotChangeAllowlist() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.setAllowedTarget(safe, stranger, true);
        assertFalse(module.allowedTargets(safe, stranger));
    }

    function testAgentCannotUnfreezeItself() public {
        _safeExec(safe, address(module), abi.encodeCall(module.setFrozen, (safe, true)));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.unfreeze(safe);
        assertTrue(module.frozen(safe));
    }

    function testAgentCannotRotateOwner() public {
        // initiateOwnerRotation is backup-only; the agent key is not backup.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotBackupKey.selector);
        module.initiateOwnerRotation(safe, agentKey);
        assertFalse(module.getPendingRotation(safe).exists);
    }

    function testAgentCannotChangeExpiryOrSetSelfAsBackup() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.setKeyPolicy(safe, agentKey, block.timestamp + 3650 days, 0, 0);
        assertEq(module.getPolicy(safe, agentKey).expiry, block.timestamp + 90 days);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.setBackupKey(safe, agentKey);
        assertEq(module.backupKey(safe), backup);
    }

    function testAgentCannotRotateOrRevokeKeys() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.rotateKey(safe, agentKey, stranger);
        assertEq(module.agentKeyOf(safe), agentKey);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.revokeKey(safe, agentKey);
        assertTrue(module.getPolicy(safe, agentKey).exists);
    }

    /// @notice Fuzzed dispatch over all 10 admin entry points as the agent
    ///         key: every one must revert, none may change state.
    function testFuzzAgentAdminAttemptsAlwaysRevert(uint8 choice, uint256 amount) public {
        choice = uint8(bound(choice, 0, 9));
        amount = bound(amount, 1, type(uint256).max);
        vm.startPrank(agentKey);
        bool succeeded;
        if (choice == 0) {
            try module.setTokenCaps(safe, agentKey, address(token), PolypadSessionKeyModuleV2.DailyCap(amount)) {
                succeeded = true;
            } catch {}
        } else if (choice == 1) {
            try module.setAllowedTarget(safe, stranger, true) {
                succeeded = true;
            } catch {}
        } else if (choice == 2) {
            try module.setKeyPolicy(safe, agentKey, block.timestamp + 365 days, 0, 0) {
                succeeded = true;
            } catch {}
        } else if (choice == 3) {
            try module.setBackupKey(safe, agentKey) {
                succeeded = true;
            } catch {}
        } else if (choice == 4) {
            try module.setFrozen(safe, false) {
                succeeded = true;
            } catch {}
        } else if (choice == 5) {
            try module.unfreeze(safe) {
                succeeded = true;
            } catch {}
        } else if (choice == 6) {
            try module.revokeKey(safe, agentKey) {
                succeeded = true;
            } catch {}
        } else if (choice == 7) {
            try module.rotateKey(safe, agentKey, stranger) {
                succeeded = true;
            } catch {}
        } else if (choice == 8) {
            try module.cancelOwnerRotation(safe) {
                succeeded = true;
            } catch {}
        } else {
            try module.initiateOwnerRotation(safe, stranger) {
                succeeded = true;
            } catch {}
        }
        vm.stopPrank();
        assertFalse(succeeded, "agent admin attempt succeeded");
    }

    // ---- Truncated / malformed token calldata fails closed ----

    function testTruncatedTransferCalldataReverts() public {
        // 4-byte selector only, and selector + partial args: abi.decode
        // must revert, never execute with a garbage amount.
        bytes memory shortData = abi.encodeWithSignature("transfer(address,uint256)");
        shortData = bytes.concat(bytes4(shortData));
        vm.prank(agentKey);
        vm.expectRevert();
        module.execute(safe, address(token), 0, shortData, EnumOperationV2.Call);
        assertEq(token.balanceOf(recipient), 0);
    }

    function testTransferFromOtherAddressReverts() public {
        bytes memory data =
            abi.encodeWithSignature("transferFrom(address,address,uint256)", stranger, recipient, 1 ether);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.TargetForbidden.selector);
        module.execute(safe, address(token), 0, data, EnumOperationV2.Call);
    }

    function testApproveToNonAllowlistedSpenderReverts() public {
        bytes memory data = abi.encodeWithSignature("approve(address,uint256)", stranger, 1 ether);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.TargetNotAllowed.selector);
        module.execute(safe, address(token), 0, data, EnumOperationV2.Call);
    }

    // ---- Owner rotation: L4 repro + guards ----

    function testRotationHappyPath() public {
        address newOwner = makeAddr("newOwner");
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        vm.warp(block.timestamp + 2 days);
        module.completeOwnerRotation(safe);
        assertEq(Safe(payable(safe)).getOwners()[0], newOwner);
        assertFalse(module.getPendingRotation(safe).exists);
    }

    function testRotationRequiresBackupKey() public {
        address newOwner = makeAddr("newOwner");
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotBackupKey.selector);
        module.initiateOwnerRotation(safe, newOwner);
        vm.prank(owner);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotBackupKey.selector);
        module.initiateOwnerRotation(safe, newOwner);
    }

    /// @notice L4 REPRO: the pending rotation record SURVIVES a reverted
    ///         Safe call (the delete is rolled back with the revert), but
    ///         the record is then STUCK: no new rotation can be initiated
    ///         (RotationAlreadyPending) and only the Safe (owner) can
    ///         cancel it. If the owner key is lost, recovery is bricked.
    ///         Setup: backup initiates; the owner then rotates directly to
    ///         someone else, so the pending swapOwner(old,new) can never
    ///         succeed.
    function testRotationL4_PendingSurvivesFailedCompleteAndSticks() public {
        address newOwner = makeAddr("newOwner");
        address otherOwner = vm.addr(otherPk);
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        // Owner rotates directly (still holds the key): pending.oldOwner is
        // no longer an owner, so the pending swapOwner can never succeed.
        _safeExec(
            safe, safe, abi.encodeWithSignature("swapOwner(address,address,address)", address(0x1), owner, otherOwner)
        );
        assertEq(Safe(payable(safe)).getOwners()[0], otherOwner);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolypadSessionKeyModuleV2.ModuleCallFailed.selector);
        module.completeOwnerRotation(safe);
        // (a) The pending record SURVIVES the failed complete.
        PolypadSessionKeyModuleV2.PendingRotation memory pending = module.getPendingRotation(safe);
        assertTrue(pending.exists, "L4: pending record was lost on failed complete");
        assertEq(pending.oldOwner, owner);
        assertEq(pending.newOwner, newOwner);
        // (b) It is STUCK: the backup cannot initiate a replacement.
        vm.prank(backup);
        vm.expectRevert(PolypadSessionKeyModuleV2.RotationAlreadyPending.selector);
        module.initiateOwnerRotation(safe, makeAddr("newOwner2"));
        // (c) Only the (new) owner can clear it, via Safe cancel.
        _safeExecAs(safe, otherPk, address(module), abi.encodeCall(module.cancelOwnerRotation, (safe)));
        assertFalse(module.getPendingRotation(safe).exists);
        // (d) After cancel, a fresh rotation works again.
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        assertTrue(module.getPendingRotation(safe).exists);
    }

    /// @notice REPRO (informational/low): setBackupKey has NO guard against
    ///         naming the agent key as backup, although the factory forbids
    ///         agentKey==backupKey at creation. Once the owner (mis)sets it,
    ///         the agent key alone can initiate an owner rotation (2-day
    ///         wait; the owner can still cancel).
    function testRepro_SetBackupKeyToAgentKeyLetsAgentInitiateRotation() public {
        _safeExec(safe, address(module), abi.encodeCall(module.setBackupKey, (safe, agentKey)));
        assertEq(module.backupKey(safe), agentKey);
        vm.prank(agentKey);
        module.initiateOwnerRotation(safe, makeAddr("attackerOwner"));
        assertTrue(module.getPendingRotation(safe).exists);
    }

    /// @notice Documents that the factory does NOT forbid owner==backupKey
    ///         (only agentKey==owner and agentKey==backupKey are checked).
    ///         owner==backup is harmless (owner can already rotate), but it
    ///         defeats the purpose of a recovery key. Informational.
    function testFactoryAllowsOwnerEqualsBackupKey() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.prank(owner); // factory is owner-only (M-01 fix)
        address w = factory.createWallet(owner, owner, agentKey2, 1_000_000, allowed, 99);
        assertEq(module.backupKey(w), owner);
    }

    // ---- Factory final-state fuzz ----

    /// @notice Fuzzed factory final state: any in-range daily cap yields a
    ///         wallet with owner as sole owner, both modules enabled,
    ///         fallback handler == 4337 module, correct singleton.
    /// forge-config: default.fuzz.runs = 25
    function testFuzzFactoryFinalState(uint256 dailyCap, uint256 saltNonce) public {
        dailyCap = bound(dailyCap, 1_000_000, 5_000_000_000);
        saltNonce = bound(saltNonce, 1000, 10_000);
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.prank(owner); // factory is owner-only (M-01 fix)
        address w = factory.createWallet(owner, backup, agentKey2, dailyCap, allowed, saltNonce);
        address[] memory owners = Safe(payable(w)).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(Safe(payable(w)).getThreshold(), 1);
        assertTrue(Safe(payable(w)).isModuleEnabled(address(module)));
        assertTrue(Safe(payable(w)).isModuleEnabled(address(agent4337)));
        assertTrue(factory.isPolypadWallet(w));
        address fallbackHandler = address(uint160(uint256(vm.load(w, FALLBACK_HANDLER_SLOT))));
        assertEq(fallbackHandler, address(agent4337));
        assertEq(ISafeProxyAudit(w).masterCopy(), address(singleton));
        assertEq(module.getTokenCaps(w, agentKey2, USDG).daily, dailyCap);
        assertEq(module.agentKeyOf(w), agentKey2);
        assertEq(identity.agentIdOf(w), 2); // second registration overall (setUp wallet was 1)
    }

    function testFactoryRejectsOutOfRangeCaps() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.expectRevert(PolypadWalletFactoryV2.DailyCapOutOfRange.selector);
        vm.prank(owner);
        factory.createWallet(owner, backup, agentKey2, 999_999, allowed, 201);
        vm.expectRevert(PolypadWalletFactoryV2.DailyCapOutOfRange.selector);
        vm.prank(owner);
        factory.createWallet(owner, backup, agentKey2, 5_000_000_001, allowed, 202);
    }
}
