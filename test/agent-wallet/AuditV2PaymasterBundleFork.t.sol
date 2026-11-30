// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice AUDIT (in-house agent audit team, Nov 22 2026) — NEW file, v2.
///         FORK variant of the paymaster bundle race, against the LIVE
///         EntryPoint v0.7 on Robinhood Chain (0x0000000071727De22E5E9d8BAf0edAc6f37da032).
///         The local-EntryPoint repro used the repo's account-abstraction
///         lib (v0.9.0 / EntryPoint v0.8 semantics); this file proves the
///         same intra-bundle race exists on live v0.7, which also validates
///         the whole bundle before executing any op.
///         Run: ROBINHOOD_RPC_URL=https://robinhood.drpc.org forge test
///         --match-contract AuditV2PaymasterBundleForkTest --fork-url $ROBINHOOD_RPC_URL
///         No mainnet transactions: everything runs on the local fork.
import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";

contract MockIdentityRegistryForkPM {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

contract AuditV2PaymasterBundleForkTest is Test {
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
        paymaster.setFactory(address(factory));
        token = new MockERC20("Token", "TKN", 0);
        deal(address(paymaster), 0.01 ether);
        paymaster.depositToEntryPoint(0.01 ether);
        paymaster.setActive(true);
    }

    function _createWallet(uint256 saltNonce) internal returns (address safe) {
        address[] memory tokens = new address[](3);
        tokens[0] = USDG;
        tokens[1] = address(token);
        tokens[2] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(100_000_000);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(2 ether);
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
        vm.prank(owner); // factory is owner-only (M-01 fix)
        safe = factory.createWalletCustom(owner, backup, agentKey, policy, saltNonce);
        deal(safe, 10 ether);
        token.mint(safe, 1000 ether);
    }

    function _packGas(uint128 verificationGasLimit, uint128 callGasLimit) internal pure returns (bytes32) {
        return bytes32((uint256(verificationGasLimit) << 128) | uint256(callGasLimit));
    }

    function _packFees(uint128 maxPriorityFeePerGas, uint128 maxFeePerGas) internal pure returns (bytes32) {
        return bytes32((uint256(maxPriorityFeePerGas) << 128) | uint256(maxFeePerGas));
    }

    function _signSafeOp(PackedUserOperation memory op, uint256 pk) internal view returns (bytes memory) {
        op.signature = abi.encodePacked(uint48(0), uint48(0));
        bytes32 opHash = agent4337.getOperationHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, opHash);
        return abi.encodePacked(uint48(0), uint48(0), abi.encodePacked(r, s, v));
    }

    function _sponsoredAgentOp(address safe, uint256 nonce) internal view returns (PackedUserOperation memory op) {
        op.sender = safe;
        op.nonce = nonce;
        op.initCode = "";
        op.accountGasLimits = _packGas(150_000, 150_000);
        op.preVerificationGas = 50_000;
        op.gasFees = _packFees(1 gwei, 1 gwei);
        // v0.7 paymasterAndData: paymaster + validation gas + postOp gas.
        // Validation gas is 80k (not 50k): the M-02 fix makes validation
        // WRITE (two maxCost reservations, ~44k gas cold on first touch),
        // so a 50k validation budget runs out of gas (AA33). maxCost is
        // 0.00048 ETH, just under the 0.0005 per-wallet cap.
        op.paymasterAndData = abi.encodePacked(address(paymaster), uint128(80_000), uint128(50_000));
        bytes memory inner = abi.encodeCall(
            module.executeVia4337,
            (
                safe,
                agentKey,
                address(token),
                0,
                abi.encodeWithSignature("transfer(address,uint256)", recipient, 1 ether),
                EnumOperationV2.Call
            )
        );
        op.callData = abi.encodeCall(agent4337.executeUserOp, (address(module), 0, inner, 0));
        op.signature = _signSafeOp(op, agentPk);
    }

    function _handleOps(PackedUserOperation[] memory ops) internal {
        // Live v0.7 EntryPoint has no EOA-bundler guard: the test contract
        // can call handleOps directly (unlike the repo lib's v0.8 EntryPoint).
        IEntryPoint(ENTRYPOINT).handleOps(ops, payable(recipient));
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
    }

    /// @notice FIXED M-02 on live v0.7: k sponsored ops from ONE wallet in
    ///         ONE bundle; the bundle must REVERT at validation once the
    ///         cumulative maxCost reservations cross the per-wallet cap, so
    ///         no op executes and spent stays 0. Probe uses TWO wallets x
    ///         1 op (a 2-op probe from one wallet would itself fail
    ///         validation now: 2 x maxCost 0.00045 > 0.0005 cap).
    function testRepro_PerWalletCapBreachedInOneBundle_Fork() public {
        PackedUserOperation[] memory pOps = new PackedUserOperation[](2);
        address[] memory probeWallets = new address[](2);
        for (uint256 i = 0; i < 2; i++) {
            probeWallets[i] = _createWallet(900 + i);
            pOps[i] = _sponsoredAgentOp(probeWallets[i], IEntryPoint(ENTRYPOINT).getNonce(probeWallets[i], 0));
        }
        _handleOps(pOps);
        uint256 actualPerOp = paymaster.spentGlobalDaily(_day()) / 2;
        assertGt(actualPerOp, 0);
        emit log_named_uint("fork probe actualGasCost per op in bundle (wei)", actualPerOp);

        vm.warp(block.timestamp + 1 days);

        // Salt 902: the probe already used 900 and 901.
        address safe = _createWallet(902);
        uint256 cap = paymaster.perWalletDailyCap();
        uint256 k = cap / actualPerOp + 2;
        assertLe(k, 12, "probe implies too many ops");
        PackedUserOperation[] memory ops = new PackedUserOperation[](k);
        uint256 nonce = IEntryPoint(ENTRYPOINT).getNonce(safe, 0);
        for (uint256 i = 0; i < k; i++) {
            ops[i] = _sponsoredAgentOp(safe, nonce + i);
        }
        vm.expectRevert(); // M-02 fix: validation fails once reservations cross the cap
        _handleOps(ops);
        uint256 spent = paymaster.spentDaily(safe, _day());
        emit log_named_uint("fork ops in bundle", k);
        emit log_named_uint("fork total spent after bundle (wei)", spent);
        assertEq(spent, 0, "FIX FAILED on fork: reverted bundle left a reservation behind");
        assertLe(spent, cap, "FIX FAILED on fork: per-wallet cap breached in one bundle");
    }
}
