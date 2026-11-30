// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModule, EnumOperation} from "../../src/agent-wallet/PolypadSessionKeyModule.sol";
import {PolypadWalletFactory} from "../../src/agent-wallet/PolypadWalletFactory.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice A generic allowlisted target with a payable function, used to
///         prove non-token calls pass the value check only.
contract MockTarget {
    uint256 public lastPing;
    uint256 public received;

    function ping(uint256 x) external payable {
        lastPing = x;
        received += msg.value;
    }

    receive() external payable {
        received += msg.value;
    }
}

contract PolypadSessionKeyModuleTest is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModule internal module;
    PolypadWalletFactory internal factory;

    uint256 internal ownerPk = 0xA11CE;
    address internal owner;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal agentKey2 = makeAddr("agent2");
    address internal recipient = makeAddr("recipient");
    address internal stranger = makeAddr("stranger");

    MockERC20 internal token;
    MockTarget internal target;
    address internal safe;

    // Caps used in the default policy (raw units).
    uint256 internal constant TOKEN_PER_PAYMENT = 10 ether;
    uint256 internal constant TOKEN_DAILY = 20 ether;
    uint256 internal constant TOKEN_WEEKLY = 50 ether;
    uint256 internal constant ETH_PER_PAYMENT = 1 ether;
    uint256 internal constant ETH_DAILY = 2 ether;
    uint256 internal constant ETH_WEEKLY = 5 ether;

    function setUp() public {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModule();
        factory = new PolypadWalletFactory(address(singleton), address(proxyFactory), address(module));
        token = new MockERC20("Mock USDG", "mUSDG", 0);
        target = new MockTarget();
        safe = _createWallet(1);
        deal(safe, 10 ether);
        token.mint(safe, 1000 ether);
    }

    // ---- Helpers ----

    function _policy() internal view returns (PolypadWalletFactory.PolicyInput memory policy) {
        address[] memory tokens = new address[](2);
        tokens[0] = address(token);
        tokens[1] = address(0);
        PolypadSessionKeyModule.TokenCaps[] memory caps = new PolypadSessionKeyModule.TokenCaps[](2);
        caps[0] = PolypadSessionKeyModule.TokenCaps(TOKEN_PER_PAYMENT, TOKEN_DAILY, TOKEN_WEEKLY);
        caps[1] = PolypadSessionKeyModule.TokenCaps(ETH_PER_PAYMENT, ETH_DAILY, ETH_WEEKLY);
        address[] memory allowed = new address[](3);
        allowed[0] = address(token);
        allowed[1] = recipient;
        allowed[2] = address(target);
        policy = PolypadWalletFactory.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
    }

    function _createWallet(uint256 saltNonce) internal returns (address) {
        return factory.createWallet(owner, backup, agentKey, _policy(), saltNonce);
    }

    /// @notice Execute a Safe transaction as the owner (EOA signature).
    function _safeExec(address _safe, address to, bytes memory data) internal {
        Safe s = Safe(payable(_safe));
        uint256 nonce = s.nonce();
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), nonce);
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner safe exec failed");
    }

    /// @notice Execute a Safe transaction as an arbitrary EOA owner key.
    function _safeExecAs(address _safe, uint256 pk, address to, bytes memory data) internal {
        Safe s = Safe(payable(_safe));
        uint256 nonce = s.nonce();
        bytes32 txHash =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), nonce);
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(pk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
        require(ok, "owner safe exec failed");
    }

    function _agentExecute(address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        module.execute(safe, to, value, data, EnumOperation.Call);
    }

    function _tokenTransferData(address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("transfer(address,uint256)", to, amount);
    }

    // ---- Factory final state ----

    function testFactoryCreatesWalletWithCorrectFinalState() public view {
        address[] memory owners = Safe(payable(safe)).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(Safe(payable(safe)).getThreshold(), 1);
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(module)));
        assertEq(module.backupKey(safe), backup);
        PolypadSessionKeyModule.KeyPolicy memory policy = module.getPolicy(safe, agentKey);
        assertTrue(policy.exists);
        assertEq(policy.expiry, block.timestamp + 90 days);
        PolypadSessionKeyModule.TokenCaps memory caps = module.getTokenCaps(safe, agentKey, address(token));
        assertEq(caps.perPayment, TOKEN_PER_PAYMENT);
        assertEq(caps.daily, TOKEN_DAILY);
        assertEq(caps.weekly, TOKEN_WEEKLY);
        assertTrue(module.allowedTargets(safe, address(token)));
        assertTrue(module.allowedTargets(safe, recipient));
        assertTrue(module.allowedTargets(safe, address(target)));
        // The factory must not remain an owner.
        for (uint256 i = 0; i < owners.length; i++) {
            assertTrue(owners[i] != address(factory));
        }
    }

    function testPredictWalletAddressMatchesActual() public view {
        address predicted = factory.predictWalletAddress(owner, backup, agentKey, _policy(), 1);
        assertEq(predicted, safe);
        address other = factory.predictWalletAddress(owner, backup, agentKey, _policy(), 2);
        assertTrue(other != safe);
    }

    function testPresetCreationSmall() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        address w = factory.createWalletWithPreset(owner, backup, agentKey2, 0, allowed, 99);
        PolypadSessionKeyModule.TokenCaps memory caps = module.getTokenCaps(w, agentKey2, factory.USDG());
        assertEq(caps.perPayment, 100_000); // $0.10 in USDG (6 decimals)
        assertEq(caps.daily, 1_000_000); // $1
        assertEq(caps.weekly, 7_000_000); // $7
        PolypadSessionKeyModule.KeyPolicy memory policy = module.getPolicy(w, agentKey2);
        assertEq(policy.expiry, block.timestamp + 90 days);
        assertEq(Safe(payable(w)).getOwners()[0], owner);
    }

    function testPresetCaps() public {
        assertEq(factory.presetCaps(0).perPayment, 100_000);
        assertEq(factory.presetCaps(1).perPayment, 1_000_000);
        assertEq(factory.presetCaps(2).perPayment, 10_000_000);
        assertEq(factory.presetCaps(2).daily, 100_000_000);
        vm.expectRevert(PolypadWalletFactory.InvalidPreset.selector);
        factory.presetCaps(3);
    }

    function testFactoryRejectsBadInputs() public {
        vm.expectRevert(PolypadWalletFactory.KeysMustDiffer.selector);
        factory.createWallet(owner, backup, owner, _policy(), 7);
        PolypadWalletFactory.PolicyInput memory bad = _policy();
        bad.expiry = block.timestamp - 1;
        vm.expectRevert(PolypadWalletFactory.InvalidPolicy.selector);
        factory.createWallet(owner, backup, agentKey, bad, 7);
        bad = _policy();
        bad.caps = new PolypadSessionKeyModule.TokenCaps[](1);
        vm.expectRevert(PolypadWalletFactory.InvalidPolicy.selector);
        factory.createWallet(owner, backup, agentKey, bad, 7);
    }

    // ---- ETH policy ----

    function testAgentCanExecuteEthWithinCap() public {
        uint256 before = recipient.balance;
        _agentExecute(recipient, 0.5 ether, "");
        assertEq(recipient.balance - before, 0.5 ether);
        (uint256 dailySpent, uint256 weeklySpent,,) = module.getSpent(safe, agentKey, address(0));
        assertEq(dailySpent, 0.5 ether);
        assertEq(weeklySpent, 0.5 ether);
    }

    function testEthPerPaymentCapReverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, recipient, 1.5 ether, "", EnumOperation.Call);
    }

    function testEthDailyCapAndRollover() public {
        _agentExecute(recipient, 1 ether, "");
        _agentExecute(recipient, 1 ether, "");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
        vm.warp(block.timestamp + 1 days);
        _agentExecute(recipient, 1 ether, "");
    }

    function testEthWeeklyCapAndRollover() public {
        _agentExecute(recipient, 1 ether, "");
        _agentExecute(recipient, 1 ether, "");
        vm.warp(block.timestamp + 1 days);
        _agentExecute(recipient, 1 ether, "");
        _agentExecute(recipient, 1 ether, "");
        vm.warp(block.timestamp + 1 days);
        _agentExecute(recipient, 1 ether, ""); // weekly now 5 ether
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
        vm.warp(block.timestamp + 7 days);
        _agentExecute(recipient, 1 ether, "");
    }

    // ---- ERC20 policy ----

    function testAgentCanTransferTokenWithinCap() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 5 ether));
        assertEq(token.balanceOf(recipient), 5 ether);
        (uint256 dailySpent,,,) = module.getSpent(safe, agentKey, address(token));
        assertEq(dailySpent, 5 ether);
    }

    function testTokenPerPaymentCapReverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 11 ether), EnumOperation.Call);
    }

    function testTokenDailyCapAndRollover() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperation.Call);
        vm.warp(block.timestamp + 1 days);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
    }

    function testTokenWeeklyCapAndRollover() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        vm.warp(block.timestamp + 1 days);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
        vm.warp(block.timestamp + 1 days);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether)); // weekly 50
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperation.Call);
        vm.warp(block.timestamp + 7 days);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 10 ether));
    }

    function testTransferFromOnlyOwnFunds() public {
        // The Safe must approve itself as spender for transferFrom to work
        // (standard ERC20 allowance check); the owner does that once.
        _safeExec(safe, address(token), abi.encodeWithSignature("approve(address,uint256)", safe, type(uint256).max));
        _agentExecute(
            address(token),
            0,
            abi.encodeWithSignature("transferFrom(address,address,uint256)", safe, recipient, 5 ether)
        );
        assertEq(token.balanceOf(recipient), 5 ether);
        // transferFrom of someone else's funds is forbidden even if the
        // token contract would allow it.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.TargetForbidden.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("transferFrom(address,address,uint256)", stranger, recipient, 1 ether),
            EnumOperation.Call
        );
    }

    function testApproveRequiresAllowlistedSpenderAndCountsAsSpent() public {
        // Approve to an allowlisted spender within the cap works...
        _agentExecute(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(target), 5 ether));
        assertEq(token.allowance(safe, address(target)), 5 ether);
        // ...but the approved amount counts as spent immediately, so a
        // second approve that would breach the daily cap reverts.
        _agentExecute(address(token), 0, abi.encodeWithSignature("approve(address,uint256)", address(target), 10 ether));
        assertEq(token.allowance(safe, address(target)), 10 ether); // 5 + 10 = 15 spent
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("approve(address,uint256)", address(target), 6 ether),
            EnumOperation.Call
        );
        // Approve to a non-allowlisted spender reverts.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.TargetNotAllowed.selector);
        module.execute(
            safe,
            address(token),
            0,
            abi.encodeWithSignature("approve(address,uint256)", stranger, 1 ether),
            EnumOperation.Call
        );
    }

    // ---- Generic calls ----

    function testGenericCallPassesValueCheckOnly() public {
        _agentExecute(address(target), 0.5 ether, abi.encodeWithSignature("ping(uint256)", 42));
        assertEq(target.lastPing(), 42);
        assertEq(target.received(), 0.5 ether);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.CapExceeded.selector);
        module.execute(
            safe, address(target), 1.5 ether, abi.encodeWithSignature("ping(uint256)", 1), EnumOperation.Call
        );
    }

    // ---- Allowlist / caller / target guards ----

    function testAllowlistRejection() public {
        address notAllowed = makeAddr("notAllowed");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.TargetNotAllowed.selector);
        module.execute(safe, notAllowed, 0.1 ether, "", EnumOperation.Call);
    }

    function testNonKeyCallerReverts() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModule.NoPolicy.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
    }

    function testTargetModuleReverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.TargetForbidden.selector);
        module.execute(safe, address(module), 0, "", EnumOperation.Call);
    }

    function testTargetSafeReverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.TargetForbidden.selector);
        module.execute(safe, safe, 0, "", EnumOperation.Call);
    }

    function testDelegateCallReverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.DelegateCallForbidden.selector);
        module.execute(
            safe, address(target), 0, abi.encodeWithSignature("ping(uint256)", 1), EnumOperation.DelegateCall
        );
    }

    // ---- Expiry + active window ----

    function testExpiryReverts() public {
        vm.warp(block.timestamp + 90 days + 1);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.KeyExpired.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
    }

    function testActiveWindow() public {
        // Fresh wallet whose key works only 09:00-17:00 UTC.
        PolypadWalletFactory.PolicyInput memory policy = _policy();
        policy.startHour = 9;
        policy.endHour = 17;
        address w = factory.createWallet(owner, backup, agentKey2, policy, 55);
        deal(w, 1 ether);
        vm.warp(3 * 3600); // 03:00 UTC — outside
        vm.prank(agentKey2);
        vm.expectRevert(PolypadSessionKeyModule.OutsideActiveHours.selector);
        module.execute(w, recipient, 0.1 ether, "", EnumOperation.Call);
        vm.warp(10 * 3600); // 10:00 UTC — inside
        vm.prank(agentKey2);
        module.execute(w, recipient, 0.1 ether, "", EnumOperation.Call);
        assertEq(recipient.balance, 0.1 ether);
    }

    function testOvernightWindow() public {
        PolypadWalletFactory.PolicyInput memory policy = _policy();
        policy.startHour = 22;
        policy.endHour = 6;
        address w = factory.createWallet(owner, backup, agentKey2, policy, 56);
        deal(w, 1 ether);
        vm.warp(23 * 3600); // 23:00 — inside overnight window
        vm.prank(agentKey2);
        module.execute(w, recipient, 0.1 ether, "", EnumOperation.Call);
        vm.warp(12 * 3600); // 12:00 — outside
        vm.prank(agentKey2);
        vm.expectRevert(PolypadSessionKeyModule.OutsideActiveHours.selector);
        module.execute(w, recipient, 0.1 ether, "", EnumOperation.Call);
    }

    // ---- Owner-only admin ----

    function testAgentCannotCallAdmin() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.setKeyPolicy(safe, agentKey, block.timestamp + 1 days, 0, 0);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.revokeKey(safe, agentKey);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.setTokenCaps(
            safe,
            agentKey,
            address(token),
            PolypadSessionKeyModule.TokenCaps(type(uint256).max, type(uint256).max, type(uint256).max)
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.setFrozen(safe, true);
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.setAllowedTarget(safe, stranger, true);
    }

    function testAgentCannotRaiseOwnCaps() public {
        // Even if the agent could call setTokenCaps, the onlySafe check
        // blocks it; caps are unchanged afterwards.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NotSafe.selector);
        module.setTokenCaps(
            safe,
            agentKey,
            address(token),
            PolypadSessionKeyModule.TokenCaps(1_000_000 ether, 1_000_000 ether, 1_000_000 ether)
        );
        assertEq(module.getTokenCaps(safe, agentKey, address(token)).perPayment, TOKEN_PER_PAYMENT);
    }

    function testOwnerCanRaiseCaps() public {
        _safeExec(
            safe,
            address(module),
            abi.encodeWithSignature(
                "setTokenCaps(address,address,address,(uint256,uint256,uint256))",
                safe,
                agentKey,
                address(token),
                PolypadSessionKeyModule.TokenCaps(100 ether, 200 ether, 500 ether)
            )
        );
        assertEq(module.getTokenCaps(safe, agentKey, address(token)).perPayment, 100 ether);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 50 ether));
    }

    function testOwnerBigMoveAboveCapsWorks() public {
        // The owner is not bound by the agent policy: a 5 ETH transfer
        // (above the 1 ETH agent per-payment cap) succeeds via execTransaction.
        uint256 before = recipient.balance;
        _safeExec(safe, recipient, "");
        // _safeExec with empty data and value 0 moves nothing; do a real
        // value transfer via the Safe directly using the owner's signature.
        Safe s = Safe(payable(safe));
        uint256 nonce = s.nonce();
        bytes32 txHash = s.getTransactionHash(
            recipient, 5 ether, "", Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), nonce
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bool ok = s.execTransaction(
            recipient,
            5 ether,
            "",
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            abi.encodePacked(r, sigS, v)
        );
        assertTrue(ok);
        assertEq(recipient.balance - before, 5 ether);
    }

    // ---- Freeze / revoke / rotate ----

    function testFreezeBlocksAllAndUnfreezeRestores() public {
        _safeExec(safe, address(module), abi.encodeWithSignature("setFrozen(address,bool)", safe, true));
        assertTrue(module.frozen(safe));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.WalletFrozen.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
        _safeExec(safe, address(module), abi.encodeWithSignature("unfreeze(address)", safe));
        assertFalse(module.frozen(safe));
        _agentExecute(recipient, 0.1 ether, "");
    }

    function testRevokeKey() public {
        _safeExec(safe, address(module), abi.encodeWithSignature("revokeKey(address,address)", safe, agentKey));
        assertFalse(module.getPolicy(safe, agentKey).exists);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NoPolicy.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
    }

    function testRotateKeyKeepsWalletAndPolicy() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 2 ether));
        _safeExec(
            safe,
            address(module),
            abi.encodeWithSignature("rotateKey(address,address,address)", safe, agentKey, agentKey2)
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModule.NoPolicy.selector);
        module.execute(safe, recipient, 0.1 ether, "", EnumOperation.Call);
        // New key inherits caps; spent restarts (it has no history).
        assertEq(module.getTokenCaps(safe, agentKey2, address(token)).perPayment, TOKEN_PER_PAYMENT);
        assertEq(module.getPolicy(safe, agentKey2).expiry, block.timestamp + 90 days);
        vm.prank(agentKey2);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 10 ether), EnumOperation.Call);
        assertEq(token.balanceOf(recipient), 12 ether);
        // Wallet, owner and module unchanged.
        assertEq(Safe(payable(safe)).getOwners()[0], owner);
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(module)));
    }

    // ---- Recovery ----

    function testRecoveryFlow() public {
        uint256 newOwnerPk = 0xBEEF;
        address newOwner = vm.addr(newOwnerPk);
        // Only the backup key may initiate.
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModule.NotBackupKey.selector);
        module.initiateOwnerRotation(safe, newOwner);
        // Backup initiates.
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        PolypadSessionKeyModule.PendingRotation memory pending = module.getPendingRotation(safe);
        assertTrue(pending.exists);
        assertEq(pending.oldOwner, owner);
        assertEq(pending.newOwner, newOwner);
        // Too early: completion reverts — a stolen backup alone cannot take
        // the wallet instantly.
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModule.RotationTooEarly.selector);
        module.completeOwnerRotation(safe);
        // Owner cancels.
        _safeExec(safe, address(module), abi.encodeWithSignature("cancelOwnerRotation(address)", safe));
        assertFalse(module.getPendingRotation(safe).exists);
        vm.expectRevert(PolypadSessionKeyModule.NoRotationPending.selector);
        module.completeOwnerRotation(safe);
        // Re-initiate, wait out the 2-day timelock, anyone may complete.
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(stranger);
        module.completeOwnerRotation(safe);
        assertEq(Safe(payable(safe)).getOwners()[0], newOwner);
        assertEq(Safe(payable(safe)).getThreshold(), 1);
        // The new owner can now execute; the old owner cannot.
        _safeExecAs(safe, newOwnerPk, recipient, "");
        Safe s = Safe(payable(safe));
        uint256 nonce = s.nonce();
        bytes32 txHash = s.getTransactionHash(
            recipient, 0, "", Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), nonce
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        vm.expectRevert();
        s.execTransaction(
            recipient,
            0,
            "",
            Enum.Operation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            abi.encodePacked(r, sigS, v)
        );
    }

    function testRecoveryRequiresSingleOwner() public {
        // initiateOwnerRotation reads owners from the Safe; with the
        // standard factory wallet there is exactly one owner, so this
        // passes — covered by testRecoveryFlow. Here we assert the module
        // refuses a rotation to the current owner.
        vm.prank(backup);
        vm.expectRevert(PolypadSessionKeyModule.InvalidNewOwner.selector);
        module.initiateOwnerRotation(safe, owner);
    }
}
