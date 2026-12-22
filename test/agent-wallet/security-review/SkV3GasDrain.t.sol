// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Polydash Blockchain Security review (N1): self-funded agent UserOps pay gas from
// the Safe at a gas price the agent key chooses. The ETH daily cap never sees it.
// Senior Engineer, review round 1: the original test is kept against the deployed
// PolypadAgent4337Module source (*_GAP, documents the old behaviour); the same op
// against PolypadAgent4337ModuleV3 now fails to drain. Sponsored (paymaster) and
// owner-deposit-funded agent ops still work.
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {PolypadSessionKeyModuleV3, EnumOperationV3} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadSessionKeyModuleV2} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadAgent4337ModuleV3} from "../../../src/agent-wallet/PolypadAgent4337ModuleV3.sol";
import {PolypadPaymaster} from "../../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../../mocks/MockERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";

contract MockIdReg {
    uint256 n = 1;

    function register(string calldata) external returns (uint256) {
        return n++;
    }
}

interface I4337Hash {
    function getOperationHash(PackedUserOperation calldata) external view returns (bytes32);
    function executeUserOp(address, uint256, bytes memory, uint8) external;
}

contract SkV3GasDrainTest is Test {
    EntryPoint ep;
    PolypadSessionKeyModuleV3 module;
    address agent4337;
    PolypadPaymaster pm;
    address safe;
    uint256 agentPk = 0xA6E17;
    address agentKey;
    address colludingBundler = makeAddr("colludingBundler");
    MockERC20 token;

    function _setUp(bool newModule) internal {
        agentKey = vm.addr(agentPk);
        ep = new EntryPoint();
        Safe singleton = new Safe();
        SafeProxyFactory pf = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV3();
        agent4337 = newModule
            ? address(new PolypadAgent4337ModuleV3(address(ep), address(module)))
            : address(new PolypadAgent4337Module(address(ep), address(module)));
        pm = new PolypadPaymaster(address(ep), address(this));
        PolypadWalletFactoryV2 f = new PolypadWalletFactoryV2(
            address(singleton),
            address(pf),
            address(module),
            agent4337,
            address(new MockIdReg()),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168),
            address(pm)
        );
        pm.setFactory(address(f));
        token = new MockERC20("T", "T", 0);
        address[] memory tokens = new address[](2);
        tokens[0] = address(token);
        tokens[1] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](2);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(1 ether);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(0); // ETH NOT allowed at all
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        PolypadWalletFactoryV2.PolicyInput memory p =
            PolypadWalletFactoryV2.PolicyInput(block.timestamp + 90 days, 0, 0, tokens, caps, allowed);
        address owner = vm.addr(0xA11CE);
        vm.prank(owner);
        safe = f.createWalletCustom(owner, makeAddr("backup"), agentKey, p, 1);
        vm.deal(safe, 3 ether);
        token.mint(safe, 10 ether);
    }

    uint256 internal constant LIVE_GAS_PRICE = 0.02 gwei; // about the Robinhood Chain price on Dec 5, 2026

    function _op(uint256 gasPrice, bytes memory paymasterAndData, uint256 amount)
        internal
        view
        returns (PackedUserOperation[] memory ops)
    {
        return _opGas(gasPrice, 1_000_000, 1_000_000, 500_000, paymasterAndData, amount);
    }

    function _opGas(
        uint256 gasPrice,
        uint256 verifGas,
        uint256 callGas,
        uint256 preVerGas,
        bytes memory paymasterAndData,
        uint256 amount
    ) internal view returns (PackedUserOperation[] memory ops) {
        PackedUserOperation memory op;
        op.sender = safe;
        op.nonce = ep.getNonce(safe, 0);
        op.accountGasLimits = bytes32((verifGas << 128) | callGas);
        op.preVerificationGas = preVerGas;
        op.gasFees = bytes32((gasPrice << 128) | gasPrice);
        op.paymasterAndData = paymasterAndData;
        op.callData = _callData(amount);
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        op.signature = _sign(op);
        ops = new PackedUserOperation[](1);
        ops[0] = op;
    }

    function _callData(uint256 amount) internal view returns (bytes memory) {
        bytes memory inner = abi.encodeCall(
            module.executeVia4337,
            (
                safe,
                agentKey,
                address(token),
                0,
                abi.encodeWithSignature("transfer(address,uint256)", agentKey, amount),
                EnumOperationV3.Call
            )
        );
        return abi.encodeCall(I4337Hash.executeUserOp, (address(module), 0, inner, 0));
    }

    function _sign(PackedUserOperation memory op) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, I4337Hash(agent4337).getOperationHash(op));
        return abi.encodePacked(uint48(0), uint48(0), r, s, v);
    }

    function _expectAA23(bytes memory inner) internal {
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector, 0, "AA23 reverted", inner));
    }

    /// Original Security test, against the DEPLOYED 4337 module source: the drain works.
    function test_selfFundedAgentOp_drainsEthViaGasPrice_GAP() public {
        _setUp(false);
        PackedUserOperation[] memory ops = _op(1000 gwei, "", 0);
        uint256 before = safe.balance + ep.balanceOf(safe);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        uint256 lost = before - (safe.balance + ep.balanceOf(safe));
        emit log_named_uint("ETH lost by Safe (wei)", lost);
        assertGt(colludingBundler.balance, 0.5 ether);
        (uint256 spentEth,) = module.getSpent(safe, agentKey, address(0));
        assertEq(spentEth, 0);
    }

    /// Review N1: a self-funded agent op at a normal gas price needs the Safe to pay the
    /// prefund. The V3 module refuses; the Safe loses nothing.
    function test_selfFundedAgentOp_drainsEthViaGasPrice_FIXED() public {
        _setUp(true);
        PackedUserOperation[] memory ops = _op(LIVE_GAS_PRICE, "", 0);
        uint256 before = safe.balance + ep.balanceOf(safe);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpMustNotPrefund.selector));
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(safe.balance + ep.balanceOf(safe), before, "no ETH left the Safe");
        assertEq(colludingBundler.balance, 0);
    }

    /// Security's original op (1000 gwei) is now refused at the fee ceiling, before the prefund path.
    function test_originalDrainOp_1000gwei_refusedByFeeCeiling() public {
        _setUp(true);
        PackedUserOperation[] memory ops = _op(1000 gwei, "", 0);
        uint256 before = safe.balance + ep.balanceOf(safe);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpFeeTooHigh.selector, 1000 gwei));
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(safe.balance + ep.balanceOf(safe), before);
        assertEq(colludingBundler.balance, 0);
    }

    /// Any gas price at all never drains the Safe: it either reverts on the fee ceiling,
    /// the prefund ceiling or the no-prefund rule.
    function testFuzz_selfFundedAgentOp_neverDrains(uint64 gasPriceGwei) public {
        _setUp(true);
        uint256 gp = bound(uint256(gasPriceGwei), 1, 2000) * 1 gwei;
        PackedUserOperation[] memory ops = _op(gp, "", 0);
        uint256 before = safe.balance;
        vm.prank(colludingBundler, colludingBundler);
        try ep.handleOps(ops, payable(colludingBundler)) {
            fail();
        } catch {}
        assertEq(safe.balance, before);
    }

    /// Review round 2, item 3. Security's residual test (r2 test_r2_ownerDeposit_burnedViaGasPrice_RESIDUAL):
    /// the owner pre-funded the EntryPoint deposit; the key tries 4 gwei to burn it to a colluding bundler.
    /// Before: 0.0029 ETH of a 0.01 ETH deposit was lost in one op. Now the op is refused at the ceiling.
    function test_ownerDeposit_burnViaGasPrice_RESIDUAL_nowBounded() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _op(4 gwei, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpFeeTooHigh.selector, 4 gwei));
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(ep.balanceOf(safe), 0.01 ether, "deposit untouched");
        assertEq(colludingBundler.balance, 0);
    }

    /// The worst op the ceilings admit (1 gwei, 500,000 gas = exactly 0.0005 ETH prefund) costs
    /// at most 0.0005 ETH of an owner deposit, and the unused part is refunded to the deposit.
    function test_ownerDeposit_worstAllowedOp_burnsAtMostPrefundCap() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _opGas(1 gwei, 200_000, 200_000, 100_000, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        uint256 burned = 0.01 ether - ep.balanceOf(safe);
        emit log_named_uint("worst-case burn per op at the ceilings (wei)", burned);
        assertLe(burned, 0.0005 ether);
        assertEq(colludingBundler.balance, burned);
        assertEq(safe.balance, 3 ether, "Safe ETH untouched");
    }

    /// Boundaries: exactly 1 gwei is accepted, 1 gwei + 1 wei is refused.
    function test_feeCeiling_boundary() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _opGas(1 gwei + 1, 200_000, 100_000, 100_000, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpFeeTooHigh.selector, 1 gwei + 1));
        ep.handleOps(ops, payable(colludingBundler));
        ops = _opGas(1 gwei, 200_000, 100_000, 100_000, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
    }

    /// Boundaries: a prefund of exactly 0.0005 ETH is accepted, one wei of gas more is refused.
    function test_prefundCeiling_boundary() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe);
        PackedUserOperation[] memory ops = _opGas(1 gwei, 200_000, 200_000, 100_001, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpPrefundTooHigh.selector, 500_001 * 1 gwei));
        ep.handleOps(ops, payable(colludingBundler));
        ops = _opGas(1 gwei, 200_000, 200_000, 100_000, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
    }

    /// Huge gas limits at a low price are also refused (the prefund, not only the price, is bounded),
    /// and paymaster gas limits count towards the prefund.
    function test_prefundCeiling_largeGasLimits_andPaymasterGasCounted() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe);
        // 2.5M gas at 0.5 gwei = 0.00125 ETH > 0.0005
        PackedUserOperation[] memory ops = _op(0.5 gwei, "", 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(
            abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpPrefundTooHigh.selector, 2_500_000 * 0.5 gwei)
        );
        ep.handleOps(ops, payable(colludingBundler));

        // 400,000 own gas + 130,000 paymaster gas at 1 gwei = 0.00053 ETH > 0.0005
        deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.01 ether, 0.1 ether);
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        ops = _opGas(1 gwei, 200_000, 100_000, 100_000, pmd, 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpPrefundTooHigh.selector, 530_000 * 1 gwei));
        ep.handleOps(ops, payable(colludingBundler));
    }

    /// The ceilings apply to agent-key ops only: an owner op still self-funds at any price.
    function test_ownerOp_notLimitedByAgentCeilings() public {
        _setUp(true);
        PackedUserOperation memory op;
        op.sender = safe;
        op.nonce = ep.getNonce(safe, 0);
        op.accountGasLimits = bytes32((uint256(1_000_000) << 128) | 1_000_000);
        op.preVerificationGas = 500_000;
        op.gasFees = bytes32((uint256(2 gwei) << 128) | 2 gwei);
        op.callData = abi.encodeCall(I4337Hash.executeUserOp, (makeAddr("dest"), 0.1 ether, "", 0));
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        (uint8 v, bytes32 r, bytes32 s2) = vm.sign(0xA11CE, I4337Hash(agent4337).getOperationHash(op));
        op.signature = abi.encodePacked(uint48(0), uint48(0), r, s2, v);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(makeAddr("dest").balance, 0.1 ether, "owner op ran");
        assertGt(colludingBundler.balance, 0, "Safe paid its own prefund (owner op, unchanged behaviour)");
    }

    /// Sponsored by the Polypad paymaster: the agent op runs, the Safe pays no gas,
    /// and the paymaster's own per-wallet cap bounds the sponsor's exposure.
    function test_agentOp_withPolypadPaymaster_works() public {
        _setUp(true);
        deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.01 ether, 0.1 ether);
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        PackedUserOperation[] memory ops = _op(LIVE_GAS_PRICE, pmd, 1e18);
        uint256 before = safe.balance;
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(token.balanceOf(agentKey), 1e18, "agent op executed");
        assertEq(safe.balance, before, "Safe paid no gas");
    }

    /// A high gas price is refused by the module ceiling before the paymaster is asked.
    function test_agentOp_withPolypadPaymaster_highGasPrice_refusedByCeiling() public {
        _setUp(true);
        deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.01 ether, 0.1 ether);
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        PackedUserOperation[] memory ops = _op(1000 gwei, pmd, 0);
        vm.prank(colludingBundler, colludingBundler);
        _expectAA23(abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpFeeTooHigh.selector, 1000 gwei));
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(safe.balance, 3 ether);
        assertEq(pm.spentGlobalDaily(block.timestamp / 1 days), 0, "paymaster budget untouched");
    }

    /// Owner-funded EntryPoint deposit: an explicit gas budget the owner sized.
    /// The op runs and the Safe's own ETH balance is untouched.
    function test_agentOp_withOwnerDeposit_works() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe); // in practice: owner Safe tx EntryPoint.depositTo(safe)
        PackedUserOperation[] memory ops = _op(LIVE_GAS_PRICE, "", 1e18);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(token.balanceOf(agentKey), 1e18);
        assertEq(safe.balance, 3 ether, "Safe ETH untouched");
        assertLt(ep.balanceOf(safe), 0.01 ether);
    }
}
