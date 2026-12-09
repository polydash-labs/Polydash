// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Polydash Blockchain Security review of PR #66 (V3). Local only, no RPC.
// Tests named *_GAP assert an OBSERVED gap (passing == gap demonstrated).
// Senior Engineer, review round 1: gaps closed in V3 are converted to *_FIXED
// (the original GAP assertion is inverted); remaining gaps keep *_GAP.
import {SessionKeyV3Base} from "../v3/SessionKeyV3Base.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

contract RevNFT is ERC721 {
    constructor() ERC721("N", "N") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract RevVault is ERC4626 {
    constructor(IERC20 a) ERC4626(a) ERC20("Share", "SHR") {}
}

/// Capped token whose allowance() always reports 0 while approve grants the full amount to anyone.
contract SpoofAllowanceToken is ERC20 {
    constructor() ERC20("Spoof", "SPF") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function allowance(address, address) public pure override returns (uint256) {
        return 0;
    }

    function approve(address spender, uint256 amount) public override returns (bool) {
        _approve(msg.sender, spender, amount); // stored, but allowance() lies
        return true;
    }

    function pull(address from, address to, uint256 a) external {
        _transfer(from, to, a);
    }
}

/// Target that tries to re-enter the module during the call.
contract Reenterer {
    PolypadSessionKeyModuleV3 public m;
    address public safe;

    constructor(PolypadSessionKeyModuleV3 _m) {
        m = _m;
    }

    function arm(address s) external {
        safe = s;
    }

    function poke() external {
        // re-enter both entry points; both must fail
        try m.execute(safe, address(this), 0, "", EnumOperationV3.Call) {
            revert("reentered execute");
        } catch {}
        try m.executeVia4337(safe, address(0x1234), address(this), 0, "", EnumOperationV3.Call) {
            revert("reentered via4337");
        } catch {}
    }
}

contract SkV3AdversarialTest is SessionKeyV3Base {
    function _allow(address t) internal {
        vm.prank(safeV3);
        moduleV3.setAllowedTarget(safeV3, t, true);
    }

    function _cap(address t, uint256 c) internal {
        vm.prank(safeV3);
        moduleV3.setTokenCaps(safeV3, agentKey, t, PolypadSessionKeyModuleV3.DailyCap(c));
    }

    function _spent(address t) internal view returns (uint256) {
        return moduleV3.spentDaily(safeV3, agentKey, t, _day());
    }

    // 1. Our original PoC (poc/test/SessionKeyBypass.t.sol) against V3.
    function test_originalPoC_increaseApproval_revertsOnV3() public {
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0xd73dd623))
        );
        moduleV3.execute(
            safeV3, address(usdg), 0, abi.encodeWithSelector(bytes4(0xd73dd623), attacker, 1e30), EnumOperationV3.Call
        );
        // control: standard approve to a non-allowlisted spender also fails
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetNotAllowed.selector);
        moduleV3.execute(
            safeV3, address(usdg), 0, abi.encodeWithSelector(bytes4(0x095ea7b3), attacker, 1e30), EnumOperationV3.Call
        );
        assertEq(usdg.allowance(safeV3, attacker), 0);
    }

    // 2. Transfer-like / allowance-like selectors NOT on the deny-list are still blocked on a CAPPED token (strict mode).
    function test_strictMode_blocksUnlistedTransferLikeSelectors() public {
        bytes4[14] memory sels = [
            bytes4(0x1296ee62), // ERC1363 transferAndCall(address,uint256)
            0x4000aea0, // transferAndCall(address,uint256,bytes)
            0xd8fbe994, // transferFromAndCall(address,address,uint256)
            0xc1d34b89, // transferFromAndCall(address,address,uint256,bytes)
            0x9bd9bbc6, // ERC777 send
            0x62ad1b83, // ERC777 operatorSend
            0xe3ee160e, // EIP-3009 transferWithAuthorization
            0xef55bec6, // EIP-3009 receiveWithAuthorization
            0x42842e0e, // safeTransferFrom(address,address,uint256)
            0xf242432a, // ERC1155 safeTransferFrom
            0x2eb2c2d6, // ERC1155 safeBatchTransferFrom
            0x7ecebe00, // nonces (view, harmless) -> still blocked
            0x2e1a7d4d, // withdraw(uint256)
            0x5c975abb // random
        ];
        for (uint256 i; i < sels.length; i++) {
            vm.prank(agentKey);
            vm.expectRevert(abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, sels[i]));
            moduleV3.execute(
                safeV3,
                address(usdg),
                0,
                abi.encodePacked(sels[i], abi.encode(attacker, 1e12, attacker)),
                EnumOperationV3.Call
            );
        }
    }

    // 3. (b) was GAP: uncapped allowlisted NFT contract -> safeTransferFrom moved NFTs out, nothing charged.
    //    FIXED (N2 partial): safeTransferFrom is deny-listed; the parsed transferFrom needs a non-zero cap.
    function test_uncappedNFT_safeTransferFrom_FIXED() public {
        RevNFT nft = new RevNFT();
        nft.mint(safeV3, 7);
        nft.mint(safeV3, 0);
        _allow(address(nft));
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0x42842e0e))
        );
        moduleV3.execute(
            safeV3,
            address(nft),
            0,
            abi.encodeWithSelector(bytes4(0x42842e0e), safeV3, attacker, 7),
            EnumOperationV3.Call
        );
        // tokenId 0 via the parsed transferFrom path (amount 0 on a cap-0 target)
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0x23b872dd))
        );
        moduleV3.execute(
            safeV3,
            address(nft),
            0,
            abi.encodeWithSelector(bytes4(0x23b872dd), safeV3, attacker, 0),
            EnumOperationV3.Call
        );
        // approve(tokenId 0) to an allowlisted spender on the NFT, likewise
        vm.prank(agentKey);
        vm.expectRevert(
            abi.encodeWithSelector(PolypadSessionKeyModuleV3.SelectorForbidden.selector, bytes4(0x095ea7b3))
        );
        moduleV3.execute(
            safeV3,
            address(nft),
            0,
            abi.encodeWithSelector(bytes4(0x095ea7b3), address(puller), 0),
            EnumOperationV3.Call
        );
        assertEq(nft.ownerOf(7), safeV3);
        assertEq(nft.ownerOf(0), safeV3);
    }

    // 4. (b) GAP (still open, V3.1 per-target selector allowlist; factory/UI guard until then): uncapped allowlisted ERC4626 vault -> redeem(shares, attacker, safe) sends the USDG underlying out uncharged.
    function test_uncappedVault_redeemToAttacker_GAP() public {
        RevVault v = new RevVault(IERC20(address(usdg)));
        usdg.mint(address(this), 500e6);
        usdg.approve(address(v), 500e6);
        v.deposit(500e6, safeV3); // owner-held position
        _allow(address(v));
        uint256 sh = v.balanceOf(safeV3);
        _execV3(address(v), 0, abi.encodeWithSignature("redeem(uint256,address,address)", sh, attacker, safeV3));
        assertEq(usdg.balanceOf(attacker), 500e6); // 5x the 100 USDG daily cap
        assertEq(_spent(address(usdg)), 0);
    }

    // 4b. Mitigation check: if the share token is capped, strict mode blocks redeem.
    function test_cappedVault_redeemBlocked() public {
        RevVault v = new RevVault(IERC20(address(usdg)));
        usdg.mint(address(this), 500e6);
        usdg.approve(address(v), 500e6);
        v.deposit(500e6, safeV3);
        _allow(address(v));
        _cap(address(v), 1);
        vm.prank(agentKey);
        vm.expectRevert();
        moduleV3.execute(
            safeV3,
            address(v),
            0,
            abi.encodeWithSignature("redeem(uint256,address,address)", 1, attacker, safeV3),
            EnumOperationV3.Call
        );
    }

    // 5. transferFrom where `from` is not the wallet reverts.
    function test_transferFrom_fromNotWallet_reverts() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.execute(
            safeV3,
            address(usdg),
            0,
            abi.encodeWithSelector(bytes4(0x23b872dd), attacker, recipient, 1),
            EnumOperationV3.Call
        );
    }

    // 6. Self-policy: key cannot target the module or the Safe; owner cannot allowlist them either.
    function test_selfPolicy_blocked() public {
        bytes memory d = abi.encodeCall(
            moduleV3.setTokenCaps,
            (safeV3, agentKey, address(usdg), PolypadSessionKeyModuleV3.DailyCap(type(uint256).max))
        );
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.execute(safeV3, address(moduleV3), 0, d, EnumOperationV3.Call);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.execute(
            safeV3, safeV3, 0, abi.encodeWithSignature("enableModule(address)", attacker), EnumOperationV3.Call
        );
        vm.prank(safeV3);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.setAllowedTarget(safeV3, address(moduleV3), true);
        // delegatecall
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.DelegateCallForbidden.selector);
        moduleV3.execute(safeV3, address(usdg), 0, "", EnumOperationV3.DelegateCall);
    }

    // 6b. was GAP (owner config): an allowlisted enabled module let the key rewrite that module's policy as the Safe.
    //     FIXED (N4): setAllowedTarget refuses an enabled module, and _execute refuses one at call time.
    function test_allowlistedOtherModule_policyRewrite_FIXED() public {
        vm.prank(safeV3);
        (bool ok,) = safeV3.call(abi.encodeWithSignature("enableModule(address)", address(moduleV2)));
        assertTrue(ok);
        vm.prank(safeV3);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.setAllowedTarget(safeV3, address(moduleV2), true);
        assertFalse(moduleV3.allowedTargets(safeV3, address(moduleV2)));
    }

    // 6c. N4, order reversed: allowlisted first, enabled as a module later -> execute refuses it.
    function test_allowlistedThenEnabledModule_executeBlocked() public {
        _allow(address(moduleV2));
        vm.prank(safeV3);
        (bool ok,) = safeV3.call(abi.encodeWithSignature("enableModule(address)", address(moduleV2)));
        assertTrue(ok);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        moduleV3.execute(
            safeV3,
            address(moduleV2),
            0,
            abi.encodeCall(
                moduleV2.setTokenCaps,
                (safeV3, attacker, address(usdg), PolypadSessionKeyModuleV2.DailyCap(type(uint256).max))
            ),
            EnumOperationV3.Call
        );
        assertEq(moduleV2.getTokenCaps(safeV3, attacker, address(usdg)).daily, 0);
        // removal of a module target is always allowed
        vm.prank(safeV3);
        moduleV3.setAllowedTarget(safeV3, address(moduleV2), false);
        assertFalse(moduleV3.allowedTargets(safeV3, address(moduleV2)));
    }

    // 7. ETH value is charged against the ETH cap.
    function test_ethValue_chargedAgainstEthCap() public {
        _execV3(address(pingTarget), 1 ether, abi.encodeWithSignature("ping()"));
        assertEq(_spent(address(0)), 1 ether);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV3.CapExceeded.selector);
        moduleV3.execute(safeV3, address(pingTarget), 1, abi.encodeWithSignature("ping()"), EnumOperationV3.Call);
    }

    // 8. Allowance spoofing: a capped token that lies in allowance() passes the post-check; outflow is limited to that token's own semantics.
    function test_lyingAllowance_onlyAffectsThatToken() public {
        SpoofAllowanceToken t = new SpoofAllowanceToken();
        t.mint(safeV3, 1000e6);
        _allow(address(t));
        _allow(address(puller));
        _cap(address(t), 10e6);
        _execV3(address(t), 0, abi.encodeWithSelector(bytes4(0x095ea7b3), address(puller), 10e6));
        assertEq(_spent(address(t)), 10e6); // charged what it asked for
        // USDG (honest) unaffected
        assertEq(usdg.allowance(safeV3, address(puller)), 0);
    }

    // 9. Reentrancy: a target re-entering both entry points during the call fails (nonReentrant).
    function test_reentrancy_blocked() public {
        Reenterer r = new Reenterer(moduleV3);
        r.arm(safeV3);
        _allow(address(r));
        _execV3(address(r), 0, abi.encodeWithSignature("poke()"));
    }

    // 10. Day rollover: full cap at 23:59:59 UTC and again at 00:00:00 -> 2x cap within 1 second (calendar-day design).
    function test_dayRollover_twoCapsInOneSecond() public {
        uint256 nextDay = (block.timestamp / 1 days + 1) * 1 days;
        vm.warp(nextDay - 1);
        _execV3(address(usdg), 0, abi.encodeWithSelector(bytes4(0xa9059cbb), recipient, DAILY_CAP));
        vm.warp(nextDay);
        _execV3(address(usdg), 0, abi.encodeWithSelector(bytes4(0xa9059cbb), recipient, DAILY_CAP));
        assertEq(usdg.balanceOf(recipient), 2 * DAILY_CAP);
    }

    // 11. Prepaid allowance survives the day boundary as an allowance; a next-day pull by the spender (via module) is re-charged (conservative).
    function test_approveDay1_pullDay2_chargedAgain() public {
        _execV3(address(usdg), 0, abi.encodeWithSelector(bytes4(0x095ea7b3), address(puller), 60e6));
        vm.warp(block.timestamp + 1 days);
        _execV3(address(puller), 0, abi.encodeCall(puller.pull, (address(usdg), safeV3, 60e6)));
        assertEq(_spent(address(usdg)), 60e6);
    }

    // 12. decreaseAllowance on a non-allowlisted, owner-granted spender works, is uncharged, and cannot raise the allowance.
    function test_decreaseAllowance_nonAllowlistedSpender() public {
        vm.prank(safeV3);
        usdg.approve(attacker, 50e6);
        _execV3(address(usdg), 0, abi.encodeWithSelector(bytes4(0xa457c2d7), attacker, 50e6));
        assertEq(usdg.allowance(safeV3, attacker), 0);
        assertEq(_spent(address(usdg)), 0);
    }
}
