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

    function _op(uint256 gasPrice, bytes memory paymasterAndData, uint256 amount)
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
        op.paymasterAndData = paymasterAndData;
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
        op.callData = abi.encodeCall(I4337Hash.executeUserOp, (address(module), 0, inner, 0));
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentPk, I4337Hash(agent4337).getOperationHash(op));
        op.signature = abi.encodePacked(uint48(0), uint48(0), r, s, v);
        ops = new PackedUserOperation[](1);
        ops[0] = op;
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

    /// Same op against PolypadAgent4337ModuleV3: validation reverts, the Safe loses nothing.
    function test_selfFundedAgentOp_drainsEthViaGasPrice_FIXED() public {
        _setUp(true);
        PackedUserOperation[] memory ops = _op(1000 gwei, "", 0);
        uint256 before = safe.balance + ep.balanceOf(safe);
        vm.prank(colludingBundler, colludingBundler);
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA23 reverted",
                abi.encodeWithSelector(PolypadAgent4337ModuleV3.AgentOpMustNotPrefund.selector)
            )
        );
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(safe.balance + ep.balanceOf(safe), before, "no ETH left the Safe");
        assertEq(colludingBundler.balance, 0);
    }

    /// Repeated attempts at any gas price fail the same way.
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

    /// Sponsored by the Polypad paymaster: the agent op runs, the Safe pays no gas,
    /// and the paymaster's own per-wallet cap bounds the sponsor's exposure.
    function test_agentOp_withPolypadPaymaster_works() public {
        _setUp(true);
        deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.01 ether, 0.1 ether); // maxCost of this op at 1 gwei is ~0.0026 ETH
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        PackedUserOperation[] memory ops = _op(1 gwei, pmd, 1e18);
        uint256 before = safe.balance;
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(token.balanceOf(agentKey), 1e18, "agent op executed");
        assertEq(safe.balance, before, "Safe paid no gas");
    }

    /// The paymaster's per-wallet daily cap bounds a high-gas-price agent op.
    function test_agentOp_withPolypadPaymaster_highGasPrice_boundedByPaymasterCap() public {
        _setUp(true);
        deal(address(pm), 1 ether);
        pm.depositToEntryPoint(1 ether);
        pm.setActive(true);
        pm.setCaps(0.01 ether, 0.1 ether);
        bytes memory pmd = abi.encodePacked(address(pm), uint128(80_000), uint128(50_000));
        PackedUserOperation[] memory ops = _op(1000 gwei, pmd, 0);
        vm.prank(colludingBundler, colludingBundler);
        vm.expectRevert(); // AA33: paymaster CapExceeded
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(safe.balance, 3 ether);
    }

    /// Owner-funded EntryPoint deposit: an explicit gas budget the owner sized.
    /// The op runs and the Safe's own ETH balance is untouched.
    function test_agentOp_withOwnerDeposit_works() public {
        _setUp(true);
        ep.depositTo{value: 0.01 ether}(safe); // in practice: owner Safe tx EntryPoint.depositTo(safe)
        PackedUserOperation[] memory ops = _op(1 gwei, "", 1e18);
        vm.prank(colludingBundler, colludingBundler);
        ep.handleOps(ops, payable(colludingBundler));
        assertEq(token.balanceOf(agentKey), 1e18);
        assertEq(safe.balance, 3 ether, "Safe ETH untouched");
        assertLt(ep.balanceOf(safe), 0.01 ether);
    }
}
