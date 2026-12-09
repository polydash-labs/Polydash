// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SessionKeyV3Base} from "./v3/SessionKeyV3Base.sol";
import {AllowanceZooToken, LyingApproveToken, MockPuller} from "./v3/SessionKeyV3Mocks.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";

interface IEntryPointDeposit {
    function depositTo(address account) external payable;
    function balanceOf(address account) external view returns (uint256);
}

/// @notice H1 (increaseApproval bypass) regression + V3 selector policy.
contract PolypadSessionKeyModuleV3Test is SessionKeyV3Base {
    // ------------------------------------------------------------------
    // Port of polydash-security poc/test/SessionKeyBypass.t.sol (local).
    // ------------------------------------------------------------------

    /// @notice On V2 the bypass works: increaseApproval(attacker, 1e30) is
    ///         not parsed, nothing is charged, the attacker drains the
    ///         wallet far beyond the $100 daily cap. This test PASSES when
    ///         the vulnerability is present (it documents V2 behaviour).
    function test_H1_V2_increaseApprovalBypass_reproduces() public {
        uint256 day = _day();
        // control: standard approve(attacker) is rejected (spender not allowlisted)
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetNotAllowed.selector);
        moduleV2.execute(safeV2, address(usdg), 0, abi.encodeWithSelector(0x095ea7b3, attacker, 1e30), _op2());
        // bypass
        _execV2(abi.encodeWithSelector(bytes4(0xd73dd623), attacker, 1e30));
        assertEq(usdg.allowance(safeV2, attacker), 1e30, "allowance granted");
        assertEq(moduleV2.spentDaily(safeV2, agentKey, address(usdg), day), 0, "nothing charged");
        uint256 bal = usdg.balanceOf(safeV2);
        vm.prank(attacker);
        usdg.transferFrom(safeV2, attacker, bal);
        assertEq(usdg.balanceOf(attacker), bal);
        assertGt(bal, DAILY_CAP * 1000, "drained >> cap");
    }

    /// @notice The same PoC against V3 reverts with SelectorForbidden.
    function test_H1_V3_increaseApprovalBypass_blocked() public {
        uint256 day = _day();
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0xd73dd623))
        );
        moduleV3.execute(
            safeV3, address(usdg), 0, abi.encodeWithSelector(bytes4(0xd73dd623), attacker, 1e30), EnumOperationV3.Call
        );
        assertEq(usdg.allowance(safeV3, attacker), 0);
        assertEq(moduleV3.spentDaily(safeV3, agentKey, address(usdg), day), 0);
    }

    // ------------------------------------------------------------------
    // Global deny-list
    // ------------------------------------------------------------------

    function _forbidden() internal pure returns (bytes4[41] memory s) {
        s = [
            bytes4(0xd73dd623),
            0x66188463,
            0x426a8493,
            0xd505accf,
            0x8fcbaf0c,
            0x9fd5a6cf,
            0x87517c45,
            0x2b67b570,
            0x2a2d80d1,
            0xa22cb465,
            0x558a7297,
            0x959b8c3f,
            0xc04a8a10,
            0x3177029f,
            0xcae9ca51,
            0xac9650d8,
            0x5ae401dc,
            0x1f0464d1,
            0x252dba42,
            0x82ad56cb,
            0x174dea71,
            0xbce38bd7,
            0x399542e9,
            0xc3077fa9,
            0xd2423b51,
            0x8d80ff0a,
            // review round 1 (N2 partial): unmetered token movements
            0x42842e0e,
            0xb88d4fde,
            0xf242432a,
            0x2eb2c2d6,
            0x36c78516,
            0x0d58b1db,
            0x30f28b7a,
            0x095bcdb6,
            0xfe99049a,
            0x9bd9bbc6,
            0x62ad1b83,
            0x1296ee62,
            0x4000aea0,
            0xd8fbe994,
            0xc1d34b89
        ];
    }

    function test_forbiddenSelectors_listed() public view {
        bytes4[41] memory s = _forbidden();
        for (uint256 i = 0; i < s.length; i++) {
            assertTrue(moduleV3.isForbiddenSelector(s[i]));
            assertFalse(moduleV3.isAllowedTokenSelector(s[i]));
        }
        assertFalse(moduleV3.isForbiddenSelector(0xa9059cbb));
        assertFalse(moduleV3.isForbiddenSelector(0x095ea7b3));
    }

    /// @notice Every deny-listed selector reverts on the capped token AND on
    ///         a non-token allowlisted target (covers uncapped tokens).
    function test_forbiddenSelectors_revert_anyTarget() public {
        bytes4[41] memory s = _forbidden();
        address[2] memory targets = [address(usdg), address(pingTarget)];
        for (uint256 t = 0; t < 2; t++) {
            for (uint256 i = 0; i < s.length; i++) {
                bytes memory data = abi.encodeWithSelector(s[i], attacker, uint256(1e30));
                vm.prank(agentKey);
                vm.expectRevert(abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, s[i]));
                moduleV3.execute(safeV3, targets[t], 0, data, EnumOperationV3.Call);
            }
        }
    }

    function test_permit_blocked() public {
        bytes memory data = abi.encodeWithSelector(
            AllowanceZooToken.permit.selector,
            safeV3,
            attacker,
            uint256(1e30),
            block.timestamp,
            uint8(27),
            bytes32(0),
            bytes32(0)
        );
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0xd505accf))
        );
        moduleV3.execute(safeV3, address(usdg), 0, data, EnumOperationV3.Call);
    }

    /// @notice multicall wrapping an increaseApproval is rejected at the
    ///         outer selector (would otherwise run with msg.sender == Safe).
    function test_multicallWrappedIncreaseApproval_blocked() public {
        bytes[] memory inner = new bytes[](1);
        inner[0] = abi.encodeWithSelector(bytes4(0xd73dd623), attacker, uint256(1e30));
        bytes memory data = abi.encodeWithSelector(AllowanceZooToken.multicall.selector, inner);
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0xac9650d8))
        );
        moduleV3.execute(safeV3, address(usdg), 0, data, EnumOperationV3.Call);
        // and the same thing DOES work on V2 (documents the second path)
        _execV2(data);
        assertEq(usdg.allowance(safeV2, attacker), 1e30);
    }

    // ------------------------------------------------------------------
    // Strict mode on capped tokens
    // ------------------------------------------------------------------

    function test_strictMode_unknownSelectorOnCappedToken_reverts() public {
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                PolypadSessionKeyModuleV3.SelectorForbidden.selector, AllowanceZooToken.ping.selector
            )
        );
        moduleV3.execute(safeV3, address(usdg), 0, abi.encodeCall(AllowanceZooToken.ping, ()), EnumOperationV3.Call);
    }

    function test_strictMode_emptyAndShortCalldataOnCappedToken_reverts() public {
        vm.prank(agentKey);
        vm.expectRevert(abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0)));
        moduleV3.execute(safeV3, address(usdg), 0, "", EnumOperationV3.Call);
        vm.prank(agentKey);
        vm.expectRevert(abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0)));
        moduleV3.execute(safeV3, address(usdg), 0, hex"a905", EnumOperationV3.Call);
    }

    function test_nonTokenTarget_genericCall_stillWorks() public {
        _execV3(address(pingTarget), 0.5 ether, abi.encodeWithSignature("ping()"));
        assertEq(pingTarget.count(), 1);
        (uint256 spentEth,) = moduleV3.getSpent(safeV3, agentKey, address(0));
        assertEq(spentEth, 0.5 ether);
    }

    // ------------------------------------------------------------------
    // Parsed paths unchanged from V2
    // ------------------------------------------------------------------

    function test_transfer_upToCap_thenCapExceeded() public {
        _execV3(address(usdg), 0, abi.encodeWithSelector(0xa9059cbb, recipient, DAILY_CAP));
        assertEq(usdg.balanceOf(recipient), DAILY_CAP);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.CapExceeded.selector);
        moduleV3.execute(
            safeV3, address(usdg), 0, abi.encodeWithSelector(0xa9059cbb, recipient, 1), EnumOperationV3.Call
        );
    }

    function test_approveAllowlistedSpender_chargedAndPullNotDoubleCharged() public {
        _execV3(address(usdg), 0, abi.encodeWithSelector(0x095ea7b3, address(puller), 40_000_000));
        (uint256 spent,) = moduleV3.getSpent(safeV3, agentKey, address(usdg));
        assertEq(spent, 40_000_000);
        _execV3(address(puller), 0, abi.encodeCall(MockPuller.pull, (address(usdg), safeV3, 40_000_000)));
        (spent,) = moduleV3.getSpent(safeV3, agentKey, address(usdg));
        assertEq(spent, 40_000_000, "pre-paid pull not charged twice");
    }

    function test_approveNonAllowlistedSpender_reverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetNotAllowed.selector);
        moduleV3.execute(
            safeV3, address(usdg), 0, abi.encodeWithSelector(0x095ea7b3, attacker, 1), EnumOperationV3.Call
        );
    }

    function test_increaseAllowance_charged_andDecreaseAllowed() public {
        _execV3(address(usdg), 0, abi.encodeWithSelector(0x39509351, address(puller), 30_000_000));
        assertEq(usdg.allowance(safeV3, address(puller)), 30_000_000);
        _execV3(address(usdg), 0, abi.encodeWithSelector(0xa457c2d7, address(puller), 10_000_000));
        assertEq(usdg.allowance(safeV3, address(puller)), 20_000_000);
        (uint256 spent,) = moduleV3.getSpent(safeV3, agentKey, address(usdg));
        assertEq(spent, 30_000_000);
    }

    function test_unchargedOwnerAllowance_pullChargedByDelta() public {
        // owner grants an allowance directly (not through the module)
        _ownerExec(safeV3, address(usdg), abi.encodeWithSelector(0x095ea7b3, address(puller), 500_000_000));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.CapExceeded.selector);
        moduleV3.execute(
            safeV3,
            address(puller),
            0,
            abi.encodeCall(MockPuller.pull, (address(usdg), safeV3, 200_000_000)),
            EnumOperationV3.Call
        );
    }

    // ------------------------------------------------------------------
    // Post-call allowance check
    // ------------------------------------------------------------------

    function test_postCallAllowanceCheck_catchesLyingToken() public {
        LyingApproveToken liar = new LyingApproveToken();
        liar.mint(safeV3, 1e12);
        _ownerExec(safeV3, address(moduleV3), abi.encodeCall(moduleV3.setAllowedTarget, (safeV3, address(liar), true)));
        _ownerExec(
            safeV3,
            address(moduleV3),
            abi.encodeCall(
                moduleV3.setTokenCaps, (safeV3, agentKey, address(liar), PolypadSessionKeyModuleV3.DailyCap(1e9))
            )
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.AllowanceCheckFailed.selector);
        moduleV3.execute(
            safeV3, address(liar), 0, abi.encodeWithSelector(0x095ea7b3, address(puller), 100), EnumOperationV3.Call
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.AllowanceCheckFailed.selector);
        moduleV3.execute(
            safeV3, address(liar), 0, abi.encodeWithSelector(0xa457c2d7, address(puller), 0), EnumOperationV3.Call
        );
    }

    /// @notice Review round 1 (N2 partial): parsed value-moving selectors
    ///         need a non-zero cap on the target, even for amount 0.
    function test_uncappedTarget_parsedSelectors_zeroAmount_reverts() public {
        AllowanceZooToken other = new AllowanceZooToken();
        other.mint(safeV3, 1e12);
        _ownerExec(safeV3, address(moduleV3), abi.encodeCall(moduleV3.setAllowedTarget, (safeV3, address(other), true)));
        bytes4[4] memory sels = [bytes4(0xa9059cbb), 0x23b872dd, 0x095ea7b3, 0x39509351];
        for (uint256 i = 0; i < 4; i++) {
            bytes memory data = sels[i] == 0x23b872dd
                ? abi.encodeWithSelector(sels[i], safeV3, address(puller), uint256(0))
                : abi.encodeWithSelector(sels[i], address(puller), uint256(0));
            vm.prank(agentKey);
            vm.expectRevert(abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, sels[i]));
            moduleV3.execute(safeV3, address(other), 0, data, EnumOperationV3.Call);
        }
        // decreaseAllowance stays open for revocation
        _execV3(address(other), 0, abi.encodeWithSelector(0xa457c2d7, address(puller), uint256(0)));
    }

    /// @notice Review round 1 (N4): an enabled module can't be allowlisted.
    function test_enabledModule_cannotBeAllowlisted() public {
        (address[] memory mods,) = Safe(payable(safeV3)).getModulesPaginated(address(1), 10);
        address m4337 = mods[0];
        vm.prank(safeV3);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.setAllowedTarget(safeV3, m4337, true);
    }

    address internal constant EP_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    /// @notice Review round 2: the EntryPoint can never be allowlisted, so
    ///         the key cannot call withdrawTo on the Safe's gas deposit.
    function test_entryPoint_cannotBeAllowlisted() public {
        vm.prank(safeV3);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.setAllowedTarget(safeV3, EP_V07, true);
        // no entry for the EntryPoint can ever exist, so `false` is rejected too (nothing to clean up)
        vm.prank(safeV3);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.setAllowedTarget(safeV3, EP_V07, false);
    }

    /// @notice `_execute` rejects the EntryPoint with TargetForbidden (not
    ///         TargetNotAllowed), so the check holds even if an allowlist
    ///         entry existed. The real deposit stays untouched.
    function test_entryPoint_executeBlocked_depositSafe() public {
        vm.etch(EP_V07, address(new EntryPoint()).code);
        IEntryPointDeposit(EP_V07).depositTo{value: 1 ether}(safeV3);
        // force an allowlist entry for EP_V07 by writing the mapping slot directly
        // (allowedTargets is the mapping at the slot found by the layout helper)
        bytes32 slot = _allowedTargetsSlot(safeV3, EP_V07);
        vm.store(address(moduleV3), slot, bytes32(uint256(1)));
        assertTrue(moduleV3.allowedTargets(safeV3, EP_V07), "test set the entry");
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.execute(
            safeV3,
            EP_V07,
            0,
            abi.encodeWithSignature("withdrawTo(address,uint256)", attacker, 1 ether),
            EnumOperationV3.Call
        );
        assertEq(IEntryPointDeposit(EP_V07).balanceOf(safeV3), 1 ether, "deposit intact");
        assertEq(attacker.balance, 0);
    }

    function _allowedTargetsSlot(address safe_, address target_) internal view returns (bytes32) {
        // brute-force locate the base slot of `allowedTargets` by probing: write via the public setter
        // on an allowed target and diff is not possible under vm; instead search small base slots.
        for (uint256 base = 0; base < 40; base++) {
            bytes32 outer = keccak256(abi.encode(safe_, base));
            bytes32 inner = keccak256(abi.encode(target_, outer));
            // probe: the pingTarget entry is known to be allowed for safeV3
            bytes32 probe = keccak256(abi.encode(address(pingTarget), outer));
            if (uint256(vm.load(address(moduleV3), probe)) == 1) return inner;
        }
        revert("allowedTargets slot not found");
    }

    // ------------------------------------------------------------------
    // Fuzz: any selector, any amount, attacker then pulls everything it can.
    // ------------------------------------------------------------------

    function testFuzz_anySelector_attackerCannotExceedCap(bytes4 selector, uint256 amount, address spenderArg) public {
        vm.assume(spenderArg != safeV3);
        uint256 balBefore = usdg.balanceOf(safeV3);
        bytes memory data = abi.encodeWithSelector(selector, spenderArg, amount);
        vm.prank(agentKey);
        try moduleV3.execute(safeV3, address(usdg), 0, data, EnumOperationV3.Call) {} catch {}
        // attacker (and the fuzzed spender) pull whatever allowance exists
        _drain(attacker);
        _drain(spenderArg);
        uint256 out = balBefore - usdg.balanceOf(safeV3);
        (uint256 spent,) = moduleV3.getSpent(safeV3, agentKey, address(usdg));
        assertLe(spent, DAILY_CAP, "spent <= cap");
        assertLe(out, spent, "outflow <= charged");
    }

    /// @notice Same, but with the five dangerous families pinned so the
    ///         fuzzer always exercises them (random bytes4 rarely hits).
    function testFuzz_knownBypassSelectors_neverGrantUnchargedAllowance(uint8 which, uint256 amount) public {
        bytes4[41] memory s = _forbidden();
        bytes4 selector = s[which % s.length];
        bytes memory data =
            selector == 0xac9650d8 ? _wrappedMulticall(amount) : abi.encodeWithSelector(selector, attacker, amount);
        vm.prank(agentKey);
        try moduleV3.execute(safeV3, address(usdg), 0, data, EnumOperationV3.Call) {
            fail();
        } catch {}
        assertEq(usdg.allowance(safeV3, attacker), 0);
    }

    function _wrappedMulticall(uint256 amount) internal view returns (bytes memory) {
        bytes[] memory inner = new bytes[](1);
        inner[0] = abi.encodeWithSelector(bytes4(0xd73dd623), attacker, amount);
        return abi.encodeWithSelector(AllowanceZooToken.multicall.selector, inner);
    }

    function _drain(address who) internal {
        if (who == address(0)) return;
        uint256 a = usdg.allowance(safeV3, who);
        uint256 b = usdg.balanceOf(safeV3);
        uint256 amt = a < b ? a : b;
        if (amt == 0) return;
        vm.prank(who);
        try usdg.transferFrom(safeV3, who, amt) {} catch {}
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function _op2() internal pure returns (PolypadSessionKeyModuleV2OpAlias) {
        return PolypadSessionKeyModuleV2OpAlias.Call;
    }

    function _ownerExec(address _safe, address to, bytes memory data) internal {
        bytes memory sig = _ownerSig(_safe, to, data);
        bool ok = Safe(payable(_safe))
            .execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sig);
        require(ok, "owner exec failed");
    }

    function _ownerSig(address _safe, address to, bytes memory data) internal view returns (bytes memory) {
        Safe s = Safe(payable(_safe));
        bytes32 h =
            s.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), s.nonce());
        (uint8 v, bytes32 r, bytes32 sS) = vm.sign(ownerPk, h);
        return abi.encodePacked(r, sS, v);
    }
}

import {
    EnumOperationV2 as PolypadSessionKeyModuleV2OpAlias
} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
