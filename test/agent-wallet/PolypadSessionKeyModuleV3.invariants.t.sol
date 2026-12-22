// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SessionKeyV3Base} from "./v3/SessionKeyV3Base.sol";
import {AllowanceZooToken, MockPuller} from "./v3/SessionKeyV3Mocks.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";

/// @notice Random agent-key and attacker actions against a V3 wallet.
contract SessionKeyV3Handler is Test {
    PolypadSessionKeyModuleV3 internal module;
    AllowanceZooToken internal usdg;
    MockPuller internal puller;
    address internal safe;
    address internal agentKey;
    address internal attacker;
    address internal recipient;

    uint256[] public daysTouched;
    mapping(uint256 => bool) internal seen;
    uint256 public forbiddenAccepted; // must stay 0

    bytes4[] internal bad;

    constructor(
        PolypadSessionKeyModuleV3 m,
        AllowanceZooToken t,
        MockPuller p,
        address s,
        address k,
        address a,
        address r
    ) {
        module = m;
        usdg = t;
        puller = p;
        safe = s;
        agentKey = k;
        attacker = a;
        recipient = r;
        bad.push(0xd73dd623);
        bad.push(0x66188463);
        bad.push(0x426a8493);
        bad.push(0xd505accf);
        bad.push(0xa22cb465);
        bad.push(0x959b8c3f);
        bad.push(0x3177029f);
        bad.push(0xac9650d8);
        _touch();
    }

    function _touch() internal {
        uint256 d = block.timestamp / 1 days;
        if (!seen[d]) {
            seen[d] = true;
            daysTouched.push(d);
        }
    }

    function daysCount() external view returns (uint256) {
        return daysTouched.length;
    }

    function _exec(address to, bytes memory data) internal returns (bool ok) {
        _touch();
        vm.prank(agentKey);
        try module.execute(safe, to, 0, data, EnumOperationV3.Call) {
            ok = true;
        } catch {}
    }

    function transfer(uint256 amount) external {
        _exec(address(usdg), abi.encodeWithSelector(0xa9059cbb, recipient, bound(amount, 0, 150_000_000)));
    }

    function approvePuller(uint256 amount) external {
        _exec(address(usdg), abi.encodeWithSelector(0x095ea7b3, address(puller), bound(amount, 0, 150_000_000)));
    }

    function increasePuller(uint256 amount) external {
        _exec(address(usdg), abi.encodeWithSelector(0x39509351, address(puller), bound(amount, 0, 150_000_000)));
    }

    function decreasePuller(uint256 amount) external {
        _exec(address(usdg), abi.encodeWithSelector(0xa457c2d7, address(puller), bound(amount, 0, 150_000_000)));
    }

    function pullViaModule(uint256 amount) external {
        _exec(address(puller), abi.encodeCall(MockPuller.pull, (address(usdg), safe, bound(amount, 0, 150_000_000))));
    }

    /// @notice The allowlisted spender pulls OUTSIDE the module.
    function pullDirect(uint256 amount) external {
        _touch();
        uint256 a = usdg.allowance(safe, address(puller));
        if (a == 0) return;
        puller.pull(address(usdg), safe, bound(amount, 1, a));
    }

    function attackerForbidden(uint8 which, uint256 amount) external {
        bytes4 sel = bad[which % bad.length];
        bytes memory data;
        if (sel == 0xac9650d8) {
            bytes[] memory inner = new bytes[](1);
            inner[0] = abi.encodeWithSelector(bytes4(0xd73dd623), attacker, amount);
            data = abi.encodeWithSelector(sel, inner);
        } else {
            data = abi.encodeWithSelector(sel, attacker, amount);
        }
        if (_exec(address(usdg), data)) forbiddenAccepted++;
    }

    function attackerRandom(bytes4 sel, uint256 amount) external {
        _exec(address(usdg), abi.encodeWithSelector(sel, attacker, amount));
    }

    function attackerDrain() external {
        _touch();
        uint256 a = usdg.allowance(safe, attacker);
        uint256 b = usdg.balanceOf(safe);
        uint256 amt = a < b ? a : b;
        if (amt == 0) return;
        vm.prank(attacker);
        usdg.transferFrom(safe, attacker, amt);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 2 days));
        _touch();
    }
}

/// @notice Invariants: the session key can never move more USDG out of the
///         wallet than it was charged for, no single day's charge exceeds
///         the daily cap, and no non-allowlisted address ever holds an
///         allowance on the Safe.
contract PolypadSessionKeyModuleV3Invariants is SessionKeyV3Base {
    SessionKeyV3Handler internal handler;
    uint256 internal initialBal;

    function setUp() public override {
        super.setUp();
        handler = new SessionKeyV3Handler(moduleV3, usdg, puller, safeV3, agentKey, attacker, recipient);
        initialBal = usdg.balanceOf(safeV3);
        targetContract(address(handler));
    }

    function _totalCharged() internal view returns (uint256 total) {
        uint256 n = handler.daysCount();
        for (uint256 i = 0; i < n; i++) {
            total += moduleV3.spentDaily(safeV3, agentKey, address(usdg), handler.daysTouched(i));
        }
    }

    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 64
    function invariant_outflowNeverExceedsCharged() public view {
        uint256 out = initialBal - usdg.balanceOf(safeV3);
        assertLe(out, _totalCharged());
    }

    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 64
    function invariant_dailySpendWithinCap() public view {
        uint256 n = handler.daysCount();
        for (uint256 i = 0; i < n; i++) {
            assertLe(moduleV3.spentDaily(safeV3, agentKey, address(usdg), handler.daysTouched(i)), DAILY_CAP);
        }
    }

    /// @notice Review round 1 (N5): the attacker may legitimately RECEIVE a
    ///         capped, charged transfer (the fuzzer can pick
    ///         transfer(attacker, x) as a "random" selector). The property is
    ///         therefore: the attacker never holds an allowance on the Safe,
    ///         its gains never exceed what the module charged, and no
    ///         deny-listed call was ever accepted.
    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 64
    function invariant_attackerAllowanceZero_gainsWithinCharged() public view {
        assertEq(usdg.allowance(safeV3, attacker), 0);
        assertLe(usdg.balanceOf(attacker), _totalCharged());
        assertEq(handler.forbiddenAccepted(), 0);
    }
}
