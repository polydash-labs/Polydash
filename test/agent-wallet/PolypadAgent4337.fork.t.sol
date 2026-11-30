// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @dev Minimal ERC-8004 Identity registry interface (reads only).
interface IIdentityRegistryRead {
    function balanceOf(address owner) external view returns (uint256);
    function ownerOf(uint256 tokenId) external view returns (address);
    function tokenURI(uint256 tokenId) external view returns (string memory);
}

/// @notice Fork test against live Robinhood Chain: factory v2 creates a
///         wallet, the Safe owns an 8004 agentId, and owner + agent
///         UserOperations execute through the live EntryPoint v0.7.
///         Run: ROBINHOOD_RPC_URL=https://robinhood.drpc.org forge test
///         --match-contract PolypadAgent4337ForkTest --fork-url $ROBINHOOD_RPC_URL
///         (or set the rpc endpoint; the test selects the "robinhood" fork).
contract PolypadAgent4337ForkTest is Test {
    address internal constant ENTRYPOINT = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    address internal constant SINGLETON = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;
    address internal constant PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address internal constant IDENTITY = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;

    uint256 internal ownerPk = 0xA11CE;
    uint256 internal agentPk = 0xA6E17;
    address internal owner;
    address internal agentKey;
    address internal backup = makeAddr("backup");
    address internal recipient = makeAddr("recipient");

    MockERC20 internal token;
    address internal safe;

    function setUp() public {
        vm.createSelectFork("robinhood");
        owner = vm.addr(ownerPk);
        agentKey = vm.addr(agentPk);
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(ENTRYPOINT, address(module));
        PolypadPaymaster placeholder = new PolypadPaymaster(ENTRYPOINT, address(this));
        factory = new PolypadWalletFactoryV2(
            SINGLETON, PROXY_FACTORY, address(module), address(agent4337), IDENTITY, USDG, address(placeholder)
        );
        paymaster = new PolypadPaymaster(ENTRYPOINT, address(factory));
        factory = new PolypadWalletFactoryV2(
            SINGLETON, PROXY_FACTORY, address(module), address(agent4337), IDENTITY, USDG, address(paymaster)
        );
        paymaster.setFactory(address(factory)); // point at the final factory
        token = new MockERC20("Token", "TKN", 0); // 3rd arg is taxBps, not decimals
        // Full policy: the simple createWallet only sets the USDG cap, so
        // a token transfer via the agent key would revert CapExceeded.
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(token);
        tokens[2] = address(0); // ETH
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000); // $100/day USDG
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(20 ether); // token
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(2 ether); // ETH
        address[] memory allowed = new address[](2);
        allowed[0] = address(token);
        allowed[1] = recipient;
        PolypadWalletFactoryV2.PolicyInput memory policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        vm.recordLogs();
        vm.prank(owner); // factory is owner-only (M-01 fix)
        safe = factory.createWalletCustom(owner, backup, agentKey, policy, 1);
        deal(safe, 10 ether);
        token.mint(safe, 1_000 ether);
    }

    // ---- Helpers ----

    function _packGas(uint128 verificationGasLimit, uint128 callGasLimit) internal pure returns (bytes32) {
        return bytes32((uint256(verificationGasLimit) << 128) | uint256(callGasLimit));
    }

    function _packFees(uint128 maxPriorityFeePerGas, uint128 maxFeePerGas) internal pure returns (bytes32) {
        return bytes32((uint256(maxPriorityFeePerGas) << 128) | uint256(maxFeePerGas));
    }

    function _signSafeOp(PackedUserOperation memory op, uint256 pk) internal view returns (bytes memory) {
        // getOperationHash reads validAfter/validUntil from the signature
        // prefix, so the 12-byte prefix must be present before hashing.
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        bytes32 opHash = agent4337.getOperationHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, opHash);
        bytes memory sig = abi.encodePacked(r, s, v);
        return abi.encodePacked(uint48(0), uint48(0), sig);
    }

    function _baseOp() internal view returns (PackedUserOperation memory op) {
        op.sender = safe;
        op.nonce = IEntryPoint(ENTRYPOINT).getNonce(safe, 0);
        op.initCode = "";
        op.accountGasLimits = _packGas(1_000_000, 1_000_000);
        op.preVerificationGas = 100_000;
        op.gasFees = _packFees(0, 1 gwei);
        op.paymasterAndData = "";
    }

    function _handleOps(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        // Beneficiary must be able to receive ETH (the test contract
        // cannot); the EntryPoint pays leftover prefund to it (AA91).
        IEntryPoint(ENTRYPOINT).handleOps(ops, payable(recipient));
    }

    function _agentOpCalldata(address to, uint256 value, bytes memory data) internal view returns (bytes memory) {
        bytes memory inner = abi.encodeCall(
            module.executeVia4337, (safe, agentKey, to, value, data, EnumOperationV2.Call)
        );
        return abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
    }

    // ---- 8004 identity ----

    function testWalletOwns8004Identity() public {
        // The Registered event from creation: agentId + agentURI + owner.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 agentId;
        string memory agentURI;
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("Registered(uint256,string,address)")) {
                agentId = uint256(logs[i].topics[1]);
                agentURI = abi.decode(logs[i].data, (string));
                assertEq(address(uint160(uint256(logs[i].topics[2]))), safe);
                found = true;
            }
        }
        assertTrue(found, "no Registered event");
        assertEq(IIdentityRegistryRead(IDENTITY).balanceOf(safe), 1);
        assertEq(IIdentityRegistryRead(IDENTITY).ownerOf(agentId), safe);
        assertEq(agentURI, factory.identityURI(safe));
    }

    // ---- 4337: owner UserOp (self-funded) ----

    function testOwnerUserOpExecutes() public {
        uint256 before = recipient.balance;
        PackedUserOperation memory op = _baseOp();
        op.callData = abi.encodeCall(agent4337.executeUserOp, (recipient, 0.1 ether, "", 0));
        op.signature = _signSafeOp(op, ownerPk);
        _handleOps(op);
        assertEq(recipient.balance - before, 0.1 ether);
    }

    // ---- 4337: agent UserOp (self-funded) ----

    function testAgentUserOpExecutesWithinDailyCap() public {
        uint256 before = token.balanceOf(recipient);
        PackedUserOperation memory op = _baseOp();
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 10 ether);
        op.callData = _agentOpCalldata(address(token), 0, transferData);
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient) - before, 10 ether);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 10 ether);
    }

    function testAgentUserOpOverDailyCapFails() public {
        // Daily cap for the token is 20 ether; try 21 ether in one op.
        PackedUserOperation memory op = _baseOp();
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 21 ether);
        op.callData = _agentOpCalldata(address(token), 0, transferData);
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 0);
    }

    function testAgentUserOpWrongKeyFails() public {
        uint256 strangerPk = 0x57A6E5;
        PackedUserOperation memory op = _baseOp();
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether);
        op.callData = _agentOpCalldata(address(token), 0, transferData);
        op.signature = _signSafeOp(op, strangerPk);
        // Validation must reject the wrong key: handleOps reverts (AA24).
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    function testAgentUserOpToNonAllowlistedTargetFails() public {
        address stranger = makeAddr("strangerTarget");
        PackedUserOperation memory op = _baseOp();
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether);
        op.callData = _agentOpCalldata(stranger, 0, transferData);
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }

    // ---- 4337: paymaster-sponsored agent UserOp ----

    function testPaymasterSponsorsAgentUserOp() public {
        // Fund the paymaster and activate sponsorship.
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);

        uint256 safeEthBefore = safe.balance;
        PackedUserOperation memory op = _baseOp();
        // Realistic gas: the paymaster's default per-wallet cap is
        // 0.0005 ETH, and maxCost is computed from the gas LIMITS, so the
        // fat 1M/1M limits in _baseOp would exceed it (0.0023 ETH at
        // 1 gwei). Hood gas is ~0.02 gwei; 500k/500k at 0.1 gwei caps
        // maxCost at ~0.000125 ETH.
        op.accountGasLimits = _packGas(500_000, 500_000);
        op.preVerificationGas = 50_000;
        // NOTE: the EntryPoint prices gas from the UserOp's OWN fees
        // (min(maxFee, maxPriority + block.basefee)), and Foundry fork
        // tests run with block.basefee == 0 — so maxPriorityFeePerGas
        // must be nonzero or actualGasCost (and postOp's accounting)
        // is 0. vm.txGasPrice does NOT affect it.
        op.gasFees = _packFees(0.1 gwei, 0.1 gwei);
        // v0.7 paymasterAndData: 20-byte paymaster + 16-byte validation
        // gas + 16-byte postOp gas (a bare 20-byte address is AA93).
        op.paymasterAndData = abi.encodePacked(address(paymaster), uint128(100_000), uint128(100_000));
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 5 ether);
        op.callData = _agentOpCalldata(address(token), 0, transferData);
        op.signature = _signSafeOp(op, agentPk);
        _handleOps(op);

        assertEq(token.balanceOf(recipient), 5 ether);
        // The Safe's ETH is untouched: the paymaster paid the gas.
        assertEq(safe.balance, safeEthBefore);
        uint256 day = block.timestamp / 1 days;
        assertGt(paymaster.spentDaily(safe, day), 0);
    }

    function testPaymasterInactiveDeniesSponsorship() public {
        // Paymaster is inactive (default): the sponsored op must fail.
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        // NOTE: setActive(true) is deliberately NOT called.
        PackedUserOperation memory op = _baseOp();
        op.paymasterAndData = abi.encodePacked(address(paymaster), uint128(100_000), uint128(100_000));
        bytes memory transferData = abi.encodeWithSignature("transfer(address,uint256)", recipient, 5 ether);
        op.callData = _agentOpCalldata(address(token), 0, transferData);
        op.signature = _signSafeOp(op, agentPk);
        // Paymaster validation reverts (inactive) → handleOps reverts.
        vm.expectRevert();
        _handleOps(op);
        assertEq(token.balanceOf(recipient), 0);
    }
}
