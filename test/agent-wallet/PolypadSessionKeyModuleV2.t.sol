// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "safe-contracts/contracts/common/Enum.sol";
import {PolypadSessionKeyModuleV2, EnumOperationV2} from "../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadAgent4337Module} from "../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice Mock ERC-8004 Identity registry: records register() calls and
///         mints incrementing agentIds to the caller.
contract MockIdentityRegistry {
    uint256 public nextId = 1;
    mapping(address => uint256) public agentIdOf;
    mapping(address => string) public uriOf;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);

    function register(string calldata agentURI) external returns (uint256 agentId) {
        agentId = nextId++;
        agentIdOf[msg.sender] = agentId;
        uriOf[msg.sender] = agentURI;
        emit Registered(agentId, agentURI, msg.sender);
    }
}

/// @notice A generic allowlisted target with a payable function, used to
///         prove non-token calls pass the value check only.
contract MockTargetV2 {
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

contract PolypadSessionKeyModuleV2Test is Test {
    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    PolypadSessionKeyModuleV2 internal module;
    PolypadAgent4337Module internal agent4337;
    PolypadPaymaster internal paymaster;
    PolypadWalletFactoryV2 internal factory;
    MockIdentityRegistry internal identity;

    // Mock EntryPoint address (only used as the 4337 module's immutable).
    address internal constant MOCK_ENTRYPOINT = address(0x0000000071727De22E5E9d8BAf0edAc6f37da032);

    uint256 internal ownerPk = 0xA11CE;
    address internal owner;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal agentKey2 = makeAddr("agent2");
    address internal recipient = makeAddr("recipient");
    address internal stranger = makeAddr("stranger");

    MockERC20 internal token;
    MockERC20 internal usdg;
    MockTargetV2 internal target;
    address internal safe;

    // Daily cap used in the default policy: $100 in 6-decimal USDG.
    uint256 internal constant DAILY_CAP = 100_000_000;
    uint256 internal constant ETH_DAILY_CAP = 2 ether;

    function setUp() public {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        module = new PolypadSessionKeyModuleV2();
        agent4337 = new PolypadAgent4337Module(MOCK_ENTRYPOINT, address(module));
        identity = new MockIdentityRegistry();
        // Paymaster needs a factory address; deploy factory first with a
        // placeholder paymaster, then the real paymaster, then re-deploy
        // the factory pointing at the real paymaster. (Constructor args
        // are immutable; the placeholder is never used.)
        PolypadPaymaster placeholder = new PolypadPaymaster(MOCK_ENTRYPOINT, address(this));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168), // USDG
            address(placeholder)
        );
        paymaster = new PolypadPaymaster(MOCK_ENTRYPOINT, address(factory));
        factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            address(module),
            address(agent4337),
            address(identity),
            address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168), // USDG
            address(paymaster)
        );
        paymaster.setFactory(address(factory)); // point at the final factory
        token = new MockERC20("Token", "TKN", 0);
        usdg = new MockERC20("USDG", "USDG", 0);
        target = new MockTargetV2();
        safe = _createWallet(1);
        deal(safe, 10 ether);
        token.mint(safe, 1_000 ether);
        usdg.mint(safe, 1_000_000_000); // $1,000,000 in 6-decimals
    }

    // ---- Helpers ----

    function _policy() internal view returns (PolypadWalletFactoryV2.PolicyInput memory policy) {
        address[] memory tokens = new address[](3);
        tokens[0] = address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168); // USDG
        tokens[1] = address(token);
        tokens[2] = address(0); // ETH
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](3);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(DAILY_CAP);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(20 ether);
        caps[2] = PolypadSessionKeyModuleV2.DailyCap(ETH_DAILY_CAP);
        address[] memory allowed = new address[](3);
        allowed[0] = address(token);
        allowed[1] = recipient;
        allowed[2] = address(target);
        policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
    }

    function _createWallet(uint256 saltNonce) internal returns (address) {
        // Use the full custom policy (token + ETH daily caps), as the
        // simple createWallet only sets the USDG cap. The factory is
        // owner-only (M-01 fix): the owner creates their own wallet.
        vm.prank(owner);
        return factory.createWalletCustom(owner, backup, agentKey, _policy(), saltNonce);
    }

    /// @notice Execute a Safe transaction as the owner (EOA signature).
    function _safeExec(address _safe, address to, bytes memory data) internal {
        Safe s = Safe(payable(_safe));
        uint256 nonce = s.nonce();
        bytes32 txHash = s.getTransactionHash(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), nonce
        );
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(ownerPk, txHash);
        bytes memory sigs = abi.encodePacked(r, sigS, v);
        bool ok = s.execTransaction(
            to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs
        );
        require(ok, "owner safe exec failed");
    }

    function _agentExecute(address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        module.execute(safe, to, value, data, EnumOperationV2.Call);
    }

    function _tokenTransferData(address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("transfer(address,uint256)", to, amount);
    }

    // ---- Factory final state (v2) ----

    function testFactoryV2CreatesWalletWithCorrectFinalState() public view {
        address[] memory owners = Safe(payable(safe)).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], owner);
        assertEq(Safe(payable(safe)).getThreshold(), 1);
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(module)));
        assertTrue(Safe(payable(safe)).isModuleEnabled(address(agent4337)));
        assertEq(module.backupKey(safe), backup);
        assertEq(module.agentKeyOf(safe), agentKey);
        PolypadSessionKeyModuleV2.KeyPolicy memory policy = module.getPolicy(safe, agentKey);
        assertTrue(policy.exists);
        assertEq(policy.expiry, block.timestamp + 90 days);
        PolypadSessionKeyModuleV2.DailyCap memory caps =
            module.getTokenCaps(safe, agentKey, address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168));
        assertEq(caps.daily, DAILY_CAP);
        assertTrue(module.allowedTargets(safe, address(token)));
        assertTrue(module.allowedTargets(safe, recipient));
        assertTrue(module.allowedTargets(safe, address(target)));
        assertTrue(factory.isPolypadWallet(safe));
        // The factory must not remain an owner.
        for (uint256 i = 0; i < owners.length; i++) {
            assertTrue(owners[i] != address(factory));
        }
        // 8004 identity registered to the Safe at creation.
        assertEq(identity.agentIdOf(safe), 1);
        assertEq(identity.uriOf(safe), factory.identityURI(safe));
    }

    function testPredictWalletAddressMatchesActual() public view {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        address predicted = factory.predictWalletAddress(owner, backup, agentKey, DAILY_CAP, allowed, 1);
        assertEq(predicted, safe);
        address other = factory.predictWalletAddress(owner, backup, agentKey, DAILY_CAP, allowed, 2);
        assertTrue(other != safe);
    }

    function testIdentityURIFormat() public view {
        // Prefix + "0x" + 40 lowercase hex chars of the Safe address.
        string memory uri = factory.identityURI(safe);
        assertEq(bytes(uri).length, 38 + 42);
        assertEq(
            uri,
            string.concat(
                "https://polypad.family/agents/wallets/",
                Strings.toHexString(uint256(uint160(safe)), 20)
            )
        );
    }

    // ---- Daily cap range (decision 3: any $1–$5000) ----

    function testFactoryRejectsDailyCapBelowOneDollar() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.expectRevert(PolypadWalletFactoryV2.DailyCapOutOfRange.selector);
        vm.prank(owner);
        factory.createWallet(owner, backup, agentKey2, 999_999, allowed, 11);
    }

    function testFactoryRejectsDailyCapAboveFiveThousand() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.expectRevert(PolypadWalletFactoryV2.DailyCapOutOfRange.selector);
        vm.prank(owner);
        factory.createWallet(owner, backup, agentKey2, 5_000_000_001, allowed, 12);
    }

    function testFactoryAcceptsDailyCapBounds() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.prank(owner);
        address w1 = factory.createWallet(owner, backup, agentKey2, 1_000_000, allowed, 13);
        assertEq(
            module.getTokenCaps(w1, agentKey2, address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168)).daily, 1_000_000
        );
        vm.prank(owner);
        address w2 = factory.createWallet(owner, backup, agentKey2, 5_000_000_000, allowed, 14);
        assertEq(
            module.getTokenCaps(w2, agentKey2, address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168)).daily, 5_000_000_000
        );
    }

    function testFactoryRejectsBadInputs() public {
        address[] memory allowed = new address[](1);
        allowed[0] = address(token);
        vm.expectRevert(PolypadWalletFactoryV2.KeysMustDiffer.selector);
        vm.prank(owner);
        factory.createWallet(owner, backup, owner, DAILY_CAP, allowed, 7);
        PolypadWalletFactoryV2.PolicyInput memory bad = _policy();
        bad.expiry = block.timestamp - 1;
        vm.expectRevert(PolypadWalletFactoryV2.InvalidPolicy.selector);
        vm.prank(owner);
        factory.createWalletCustom(owner, backup, agentKey, bad, 7);
    }

    // ---- Decision 5: daily cap is the ONLY bound ----

    function testSinglePaymentUpToFullDailyCapPasses() public {
        // No per-payment cap in v2: one transfer of the entire daily cap.
        uint256 before = token.balanceOf(recipient);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 20 ether));
        assertEq(token.balanceOf(recipient) - before, 20 ether);
        (uint256 spent,) = module.getSpent(safe, agentKey, address(token));
        assertEq(spent, 20 ether);
    }

    function testSecondPaymentOverDailyCapFails() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 20 ether));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1), EnumOperationV2.Call);
    }

    function testDailyCapResetsNextDay() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 20 ether));
        vm.warp(block.timestamp + 1 days);
        uint256 before = token.balanceOf(recipient);
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 20 ether));
        assertEq(token.balanceOf(recipient) - before, 20 ether);
    }

    function testNonAllowlistedTargetFails() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.TargetNotAllowed.selector);
        module.execute(safe, stranger, 0, "", EnumOperationV2.Call);
    }

    function testDelegateCallForbidden() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.DelegateCallForbidden.selector);
        module.execute(safe, address(target), 0, "", EnumOperationV2.DelegateCall);
    }

    function testStrangerCannotExecute() public {
        vm.prank(stranger);
        vm.expectRevert(PolypadSessionKeyModuleV2.NoPolicy.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperationV2.Call);
    }

    function testApproveCountsAgainstDailyCap() public {
        // Approve 20 ether (full daily cap) then a transfer must fail.
        bytes memory approveData = abi.encodeWithSignature("approve(address,uint256)", recipient, 20 ether);
        _agentExecute(address(token), 0, approveData);
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.CapExceeded.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1), EnumOperationV2.Call);
    }

    // ---- Freeze / rotate / revoke ----

    function testFreezeBlocksAgent() public {
        _safeExec(safe, address(module), abi.encodeCall(module.setFrozen, (safe, true)));
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.WalletFrozen.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperationV2.Call);
        _safeExec(safe, address(module), abi.encodeCall(module.setFrozen, (safe, false)));
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 1 ether));
        assertEq(token.balanceOf(recipient), 1 ether);
    }

    function testRotateKeyCarriesCaps() public {
        _agentExecute(address(token), 0, _tokenTransferData(recipient, 5 ether));
        _safeExec(safe, address(module), abi.encodeCall(module.rotateKey, (safe, agentKey, agentKey2)));
        assertEq(module.agentKeyOf(safe), agentKey2);
        assertEq(module.getTokenCaps(safe, agentKey2, address(token)).daily, 20 ether);
        vm.prank(agentKey2);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperationV2.Call);
        assertEq(token.balanceOf(recipient), 6 ether);
        // Old key is dead.
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NoPolicy.selector);
        module.execute(safe, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperationV2.Call);
    }

    // ---- Recovery: 2-day timelock unchanged ----

    function testOwnerRotationTwoDayTimelock() public {
        address newOwner = makeAddr("newOwner");
        vm.prank(backup);
        module.initiateOwnerRotation(safe, newOwner);
        vm.expectRevert(PolypadSessionKeyModuleV2.RotationTooEarly.selector);
        module.completeOwnerRotation(safe);
        vm.warp(block.timestamp + 2 days);
        module.completeOwnerRotation(safe);
        assertEq(Safe(payable(safe)).getOwners()[0], newOwner);
    }

    // ---- 4337 path entry point (direct check) ----

    function testExecuteVia4337RequiresSafeCaller() public {
        vm.prank(agentKey);
        vm.expectRevert(PolypadSessionKeyModuleV2.NotSafe.selector);
        module.executeVia4337(
            safe, agentKey, address(token), 0, _tokenTransferData(recipient, 1 ether), EnumOperationV2.Call
        );
    }
}
