// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {PolypadSessionKeyModuleV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IPaymaster} from "@account-abstraction/contracts/interfaces/IPaymaster.sol";

/// @notice Mock EntryPoint: tracks deposits per account, no validation.
contract MockEntryPoint {
    mapping(address => uint256) public deposits;

    function depositTo(address account) external payable {
        deposits[account] += msg.value;
    }

    function balanceOf(address account) external view returns (uint256) {
        return deposits[account];
    }

    function withdrawTo(address payable to, uint256 amount) external {
        deposits[msg.sender] -= amount;
        to.transfer(amount);
    }

    receive() external payable {}
}

/// @notice Mock ERC-8004 Identity registry (same as in the v2 module test).
contract MockIdentityRegistryPM {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

contract PolypadPaymasterTest is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockEntryPoint internal entryPoint;
    MockIdentityRegistryPM internal identity;

    address internal entryPointAddr;
    uint256 internal ownerPk = 0xA11CE;
    address internal owner;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal recipient = makeAddr("recipient");

    address internal safe;
    address internal strangerWallet = makeAddr("strangerWallet");

    function setUp() public {
        owner = vm.addr(ownerPk);
        entryPoint = new MockEntryPoint();
        entryPointAddr = address(entryPoint);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(entryPointAddr, address(module));
        identity = new MockIdentityRegistryPM();
        PolypadPaymaster placeholder = new PolypadPaymaster(entryPointAddr, address(this));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168),
            address(placeholder)
        );
        paymaster = new PolypadPaymaster(entryPointAddr, address(factory));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168),
            address(paymaster)
        );
        paymaster.setFactory(address(factory)); // point at the final factory
        address[] memory allowed = new address[](1);
        allowed[0] = recipient;
        vm.prank(owner); // factory is owner-only (M-01 fix)
        safe = factory.createWallet(owner, backup, agentKey, 100_000_000, allowed, 1);
        // Fund the paymaster's EntryPoint deposit (0.01 ETH).
        deal(address(paymaster), 0.01 ether);
        vm.prank(address(this));
        paymaster.depositToEntryPoint(0.01 ether);
    }

    function _userOp(address sender, uint256 maxCost) internal pure returns (PackedUserOperation memory op) {
        op.sender = sender;
        op.nonce = 0;
        op.initCode = "";
        op.callData = "";
        op.accountGasLimits = bytes32(uint256(0));
        op.preVerificationGas = 0;
        op.gasFees = bytes32(uint256(0));
        op.paymasterAndData = "";
        op.signature = "";
        // maxCost is enforced by the caller via the mock (not used here);
        // silence the unused warning by using it in a no-op way.
        maxCost;
    }

    function _validate(address sender, uint256 maxCost) internal returns (bytes memory, uint256) {
        PackedUserOperation memory op = _userOp(sender, maxCost);
        vm.prank(entryPointAddr);
        return paymaster.validatePaymasterUserOp(op, bytes32(0), maxCost);
    }

    // ---- Defaults ----

    function testDefaultsUnfundedAndInactive() public view {
        assertFalse(paymaster.active());
        assertEq(paymaster.perWalletDailyCap(), 0.0005 ether);
        assertEq(paymaster.globalDailyCap(), 0.002 ether);
        assertEq(paymaster.entryPoint(), entryPointAddr);
        assertEq(address(paymaster.factory()), address(factory));
    }

    function testInactiveReverts() public {
        vm.expectRevert(PolypadPaymaster.SponsorshipInactive.selector);
        _validate(safe, 0.0001 ether);
    }

    function testNonWalletSenderReverts() public {
        paymaster.setActive(true);
        vm.expectRevert(PolypadPaymaster.NotSponsoredWallet.selector);
        _validate(strangerWallet, 0.0001 ether);
    }

    function testOnlyEntryPointCanValidate() public {
        paymaster.setActive(true);
        PackedUserOperation memory op = _userOp(safe, 0.0001 ether);
        vm.expectRevert(PolypadPaymaster.NotEntryPoint.selector);
        paymaster.validatePaymasterUserOp(op, bytes32(0), 0.0001 ether);
    }

    function testValidSponsorshipReturnsSenderContext() public {
        paymaster.setActive(true);
        (bytes memory context, uint256 validationData) = _validate(safe, 0.0001 ether);
        assertEq(validationData, 0);
        (address ctxSender, uint256 ctxReserved) = abi.decode(context, (address, uint256));
        assertEq(ctxSender, safe);
        assertEq(ctxReserved, 0.0001 ether); // M-02: validation reserves maxCost
    }

    function testPerWalletCapEnforced() public {
        paymaster.setActive(true);
        // Spend the full per-wallet daily cap via postOp, then validate fails.
        // Context carries reserved == 0 here (direct postOp, no prior
        // validation), so postOp charges the full actual cost.
        vm.prank(entryPointAddr);
        paymaster.postOp(
            IPaymaster.PostOpMode.opSucceeded, abi.encode(safe, 0), 0.0005 ether, 0
        );
        vm.expectRevert(PolypadPaymaster.CapExceeded.selector);
        _validate(safe, 1);
    }

    function testGlobalCapEnforced() public {
        paymaster.setActive(true);
        // Spend the full global daily cap, then any wallet fails.
        // (reserved == 0: direct postOp, no prior validation.)
        vm.prank(entryPointAddr);
        paymaster.postOp(
            IPaymaster.PostOpMode.opSucceeded, abi.encode(safe, 0), 0.002 ether, 0
        );
        vm.expectRevert(PolypadPaymaster.CapExceeded.selector);
        _validate(safe, 1);
    }

    function testInsufficientDepositReverts() public {
        // Drain the deposit via a second paymaster-free path: withdraw it
        // to an EOA (the test contract itself has no receive()).
        paymaster.setActive(true);
        paymaster.withdrawFromEntryPoint(payable(recipient), 0.01 ether);
        vm.expectRevert(PolypadPaymaster.InsufficientDeposit.selector);
        _validate(safe, 0.0001 ether);
    }

    function testPostOpChargesActualCostEvenOnRevert() public {
        paymaster.setActive(true);
        vm.prank(entryPointAddr);
        paymaster.postOp(
            IPaymaster.PostOpMode.opReverted, abi.encode(safe, 0), 0.0002 ether, 0
        );
        uint256 day = block.timestamp / 1 days;
        assertEq(paymaster.spentDaily(safe, day), 0.0002 ether);
        assertEq(paymaster.spentGlobalDaily(day), 0.0002 ether);
    }

    function testCapsResetNextDay() public {
        paymaster.setActive(true);
        vm.prank(entryPointAddr);
        paymaster.postOp(
            IPaymaster.PostOpMode.opSucceeded, abi.encode(safe, 0), 0.0005 ether, 0
        );
        vm.warp(block.timestamp + 1 days);
        (bytes memory context, uint256 validationData) = _validate(safe, 0.0001 ether);
        assertEq(validationData, 0);
        (address ctxSender, uint256 ctxReserved) = abi.decode(context, (address, uint256));
        assertEq(ctxSender, safe);
        assertEq(ctxReserved, 0.0001 ether); // M-02: validation reserves maxCost
    }

    function testOwnerCanChangeCapsAndActive() public {
        paymaster.setCaps(0.001 ether, 0.005 ether);
        assertEq(paymaster.perWalletDailyCap(), 0.001 ether);
        assertEq(paymaster.globalDailyCap(), 0.005 ether);
        paymaster.setActive(true);
        assertTrue(paymaster.active());
    }

    function testNonOwnerCannotChangeConfig() public {
        vm.prank(strangerWallet);
        vm.expectRevert();
        paymaster.setActive(true);
    }
}
