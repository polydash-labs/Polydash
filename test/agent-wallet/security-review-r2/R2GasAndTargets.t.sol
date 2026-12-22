// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
// Polydash Blockchain Security, PR #66 round 2 (b5a7bd7). Local only.
// Ported by the Senior Engineer for review round 2: the N1 residual test now expects the
// fee ceiling to refuse the op (*_nowBounded); EntryPoint-target tests are new.
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadSessionKeyModuleV2} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337ModuleV3} from "../../../src/agent-wallet/PolypadAgent4337ModuleV3.sol";
import {PolypadPaymaster} from "../../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../../mocks/MockERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

contract R2IdReg {
    uint256 n = 1;

    function register(string calldata) external returns (uint256) {
        return n++;
    }
}

contract R2NFT is ERC721 {
    constructor() ERC721("N", "N") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract R2Target {
    function ping() external {}
}

contract R2GasAndTargetsTest is Test {
    EntryPoint ep;
    PolypadSessionKeyModuleV3 module;
    PolypadAgent4337ModuleV3 m4337;
    PolypadPaymaster pm;
    PolypadWalletFactoryV2 f;
    MockERC20 token;
    uint256 ownerPk = 0xA11CE;
    address owner;
    address bundler = makeAddr("colludingBundler");

    function setUp() public {
        owner = vm.addr(ownerPk);
        ep = new EntryPoint();
        module = new PolypadSessionKeyModuleV3();
        m4337 = new PolypadAgent4337ModuleV3(address(ep), address(module));
        pm = new PolypadPaymaster(address(ep), address(this));
        f = new PolypadWalletFactoryV2(
            address(new Safe()),
            address(new SafeProxyFactory()),
            address(module),
            address(m4337),
            address(new R2IdReg()),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168),
            address(pm)
        );
        pm.setFactory(address(f));
        token = new MockERC20("T", "T", 0);
    }

    function _wallet(address who, address key, uint256 salt) internal returns (address safe) {
        address[] memory tokens = new address[](2);
        tokens[0] = address(token);
        tokens[1] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](2);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(1 ether);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(0);
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.prank(who);
        safe = f.createWalletCustom(
            who,
            makeAddr("backup"),
            key,
            PolypadWalletFactoryV2.PolicyInput(block.timestamp + 90 days, 0, 0, tokens, caps, allowed),
            salt
        );
        token.mint(safe, 10 ether);
    }

    function _op(address safe, bytes memory callData, uint256 gasPrice, bytes memory pmd, uint256 pk, bool ownerSig)
        internal
        view
        returns (PackedUserOperation[] memory ops)
    {
        PackedUserOperation memory op;
        op.sender = safe;
        op.nonce = ep.getNonce(safe, 0);
        op.accountGasLimits = bytes32((uint256(1_000_000) << 128) | 1_000_000);
        op.preVerificationGas = 500_000;
        op.gasFees = bytes32((gasPrice << 128) | gasPrice);
        op.paymasterAndData = pmd;
        op.callData = callData;
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, m4337.getOperationHash(op));
        ownerSig; // same raw-hash signature format for owner (checkSignatures, v 27/28) and agent paths
        op.signature = abi.encodePacked(uint48(0), uint48(0), r, s, v);
        ops = new PackedUserOperation[](1);
        ops[0] = op;
    }

    function _agentCall(address safe, address key, uint256 amt) internal view returns (bytes memory) {
        bytes memory inner = abi.encodeCall(
            module.executeVia4337,
            (
                safe,
                key,
                address(token),
                0,
                abi.encodeWithSignature("transfer(address,uint256)", key, amt),
                EnumOperationV3.Call
            )
        );
        return abi.encodeCall(m4337.executeUserOp, (address(module), 0, inner, 0));
    }

    function _run(PackedUserOperation[] memory ops) internal {
        vm.prank(bundler, bundler);
        ep.handleOps(ops, payable(bundler));
    }

    // N1 residual (Security r2), now bounded: the key tries 4 gwei against an owner-funded deposit.
    // Before round 2 this burned ~0.0029 ETH to the bundler; now the 1 gwei ceiling refuses the op.
    function test_r2_ownerDeposit_burnedViaGasPrice_RESIDUAL_nowBounded() public {
        uint256 pk = 0xA6E17;
        address safe = _wallet(owner, vm.addr(pk), 1);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _op(safe, _agentCall(safe, vm.addr(pk), 0), 4 gwei, "", pk, false);
        vm.prank(bundler, bundler);
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA23 reverted",
                abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpFeeTooHigh.selector, 4 gwei)
            )
        );
        ep.handleOps(ops, payable(bundler));
        assertEq(bundler.balance, 0);
        assertEq(ep.balanceOf(safe), 0.01 ether);
    }

    // At the ceilings (1 gwei, 500,000 gas) the worst case is 0.0005 ETH per op, vs 0.0029 ETH before.
    function test_r2_ownerDeposit_worstAllowedOp_boundedBy_prefundCap() public {
        uint256 pk = 0xA6E17;
        address safe = _wallet(owner, vm.addr(pk), 1);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _op(safe, _agentCall(safe, vm.addr(pk), 0), 1 gwei, "", pk, false);
        ops[0].accountGasLimits = bytes32((uint256(200_000) << 128) | 200_000);
        ops[0].preVerificationGas = 100_000;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, m4337.getOperationHash(ops[0]));
        ops[0].signature = abi.encodePacked(uint48(0), uint48(0), r, s, v);
        _run(ops);
        assertLe(bundler.balance, 0.0005 ether);
        assertGt(bundler.balance, 0);
    }

    // N1: deposit smaller than prefund -> rejected, deposit untouched.
    function test_r2_partialDeposit_rejected() public {
        uint256 pk = 0xA6E17;
        address safe = _wallet(owner, vm.addr(pk), 1);
        vm.deal(safe, 1 ether);
        ep.depositTo{value: 0.001 ether}(safe);
        PackedUserOperation[] memory ops = _op(safe, _agentCall(safe, vm.addr(pk), 0), 4 gwei, "", pk, false);
        vm.prank(bundler, bundler);
        vm.expectRevert();
        ep.handleOps(ops, payable(bundler));
        assertEq(ep.balanceOf(safe), 0.001 ether);
        assertEq(safe.balance, 1 ether);
    }

    // N1 regression check: an OWNER op still self-funds from the Safe.
    function test_r2_ownerOp_selfFunded_stillWorks() public {
        address safe = _wallet(owner, vm.addr(0xA6E17), 1);
        vm.deal(safe, 1 ether);
        bytes memory cd = abi.encodeCall(
            m4337.executeUserOp,
            (address(token), 0, abi.encodeWithSignature("transfer(address,uint256)", owner, 1 ether), 0)
        );
        _run(_op(safe, cd, 1 gwei, "", ownerPk, true));
        assertEq(token.balanceOf(owner), 1 ether);
        assertLt(safe.balance, 1 ether); // paid its own prefund
    }

    // Paymaster: anyone can create a factory wallet (msg.sender == owner), so one actor with N self-made
    // wallets can spend the GLOBAL daily sponsorship at a high gas price and deny it to real users.
    function test_r2_paymaster_globalCapExhaustedBySelfMadeWallets() public {
        vm.deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.0005 ether, 0.002 ether); // live values on 0x03db…86EA
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        address attacker = makeAddr("attacker");
        uint256 price = uint256(0.0005 ether) / 2_630_000; // maxCost just under the per-wallet cap
        uint256 okOps;
        for (uint256 i = 0; i < 60; i++) {
            uint256 pk = 0xBAD00 + i;
            address s = _wallet(attacker, vm.addr(pk), 100 + i);
            for (uint256 j = 0; j < 1; j++) {
                uint256 rem = 0.002 ether - pm.spentGlobalDaily(block.timestamp / 1 days);
                if (rem < 2_630_000 * 0.02 gwei) break;
                price = (rem < 0.0005 ether ? rem : 0.0005 ether) / 2_630_000;
                PackedUserOperation[] memory aops = _op(s, _agentCall(s, vm.addr(pk), 0), price, pmd, pk, false);
                vm.prank(bundler, bundler);
                try ep.handleOps(aops, payable(bundler)) {
                    okOps++;
                } catch {
                    break;
                }
            }
        }
        emit log_named_uint("attacker ops sponsored", okOps);
        emit log_named_uint("sponsorship ETH sent to colluding bundler", bundler.balance);
        // a real user's normal op is now refused for the rest of the UTC day
        uint256 upk = 0xA6E17;
        address victim = _wallet(owner, vm.addr(upk), 1);
        PackedUserOperation[] memory vops =
            _op(victim, _agentCall(victim, vm.addr(upk), 1e18), 0.02 gwei, pmd, upk, false);
        vm.prank(bundler, bundler);
        vm.expectRevert();
        ep.handleOps(vops, payable(bundler));
    }

    // Non-zero-cap rule: NFT tokenId 0 transferFrom / approve on an uncapped target now revert.
    function test_r2_nftTokenId0_blocked() public {
        uint256 pk = 0xA6E17;
        address key = vm.addr(pk);
        address safe = _wallet(owner, key, 1);
        R2NFT nft = new R2NFT();
        nft.mint(safe, 0);
        vm.prank(safe);
        module.setAllowedTarget(safe, address(nft), true);
        vm.prank(key);
        vm.expectRevert();
        module.execute(
            safe, address(nft), 0, abi.encodeWithSelector(bytes4(0x23b872dd), safe, key, 0), EnumOperationV3.Call
        );
        vm.prank(key);
        vm.expectRevert();
        module.execute(safe, address(nft), 0, abi.encodeWithSelector(bytes4(0x095ea7b3), key, 0), EnumOperationV3.Call);
        assertEq(nft.ownerOf(0), safe);
    }

    // N4 ordering: allowlist first, enable as module later -> execute blocked; disable again -> works; remove always allowed.
    function test_r2_moduleEnabledLater_thenDisabled() public {
        uint256 pk = 0xA6E17;
        address key = vm.addr(pk);
        address safe = _wallet(owner, key, 1);
        R2Target t = new R2Target();
        vm.prank(safe);
        module.setAllowedTarget(safe, address(t), true);
        vm.prank(safe);
        (bool ok,) = safe.call(abi.encodeWithSignature("enableModule(address)", address(t)));
        assertTrue(ok);
        vm.prank(key);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        module.execute(safe, address(t), 0, abi.encodeWithSignature("ping()"), EnumOperationV3.Call);
        vm.prank(safe); // removal allowed while enabled
        module.setAllowedTarget(safe, address(t), false);
        vm.prank(safe);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        module.setAllowedTarget(safe, address(t), true);
        vm.prank(safe);
        (ok,) = safe.call(abi.encodeWithSignature("disableModule(address,address)", address(1), address(t)));
        assertTrue(ok);
        vm.prank(safe);
        module.setAllowedTarget(safe, address(t), true);
        vm.prank(key);
        module.execute(safe, address(t), 0, abi.encodeWithSignature("ping()"), EnumOperationV3.Call);
    }

    // Review round 2, item 2: the EntryPoint is a forbidden target, so a key can never call
    // withdrawTo(attacker) on the Safe's deposit.
    function test_r2_entryPoint_forbiddenTarget() public {
        address EP = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
        uint256 pk = 0xA6E17;
        address key = vm.addr(pk);
        address safe = _wallet(owner, key, 1);
        vm.etch(EP, address(ep).code);
        EntryPoint(payable(EP)).depositTo{value: 1 ether}(safe);
        vm.prank(safe);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        module.setAllowedTarget(safe, EP, true);
        vm.prank(key);
        vm.expectRevert(PolypadSessionKeyModuleV3.TargetForbidden.selector);
        module.execute(
            safe, EP, 0, abi.encodeWithSignature("withdrawTo(address,uint256)", key, 1 ether), EnumOperationV3.Call
        );
        assertEq(EntryPoint(payable(EP)).balanceOf(safe), 1 ether);
    }
}
