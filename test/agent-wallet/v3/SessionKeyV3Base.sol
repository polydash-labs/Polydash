// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "safe-contracts/contracts/Safe.sol";
import {SafeProxyFactory} from "safe-contracts/contracts/proxies/SafeProxyFactory.sol";
import {PolypadSessionKeyModuleV2} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {PolypadSessionKeyModuleV3} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {PolypadAgent4337Module} from "../../../src/agent-wallet/PolypadAgent4337Module.sol";
import {PolypadPaymaster} from "../../../src/agent-wallet/PolypadPaymaster.sol";
import {PolypadWalletFactoryV2} from "../../../src/agent-wallet/PolypadWalletFactoryV2.sol";
import {EnumOperationV2 as PolypadSessionKeyModuleV2Op} from "../../../src/agent-wallet/PolypadSessionKeyModuleV2.sol";
import {EnumOperationV3 as PolypadSessionKeyModuleV3Op} from "../../../src/agent-wallet/PolypadSessionKeyModuleV3.sol";
import {AllowanceZooToken, MockPuller, MockPingTarget} from "./SessionKeyV3Mocks.sol";

contract MockIdentityRegistryV3 {
    uint256 public nextId = 1;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
    }
}

/// @notice Shared setup: real Safe v1.4.1 wallets created by the UNCHANGED
///         PolypadWalletFactoryV2 source, once wired to the V2 module and
///         once to the V3 module (constructor argument only). This doubles
///         as the interface-compatibility check for the V3 migration.
abstract contract SessionKeyV3Base is Test {
    address internal constant ENTRYPOINT = address(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    uint256 internal constant DAILY_CAP = 100_000_000; // $100 in 6 decimals

    address internal owner;
    uint256 internal ownerPk = 0xA11CE;
    address internal backup = makeAddr("backup");
    address internal agentKey = makeAddr("agent");
    address internal attacker = makeAddr("attacker");
    address internal recipient = makeAddr("recipient");

    Safe internal singleton;
    SafeProxyFactory internal proxyFactory;
    MockIdentityRegistryV3 internal identity;
    AllowanceZooToken internal usdg;
    MockPuller internal puller;
    MockPingTarget internal pingTarget;

    PolypadSessionKeyModuleV2 internal moduleV2;
    PolypadSessionKeyModuleV3 internal moduleV3;
    address internal safeV2;
    address internal safeV3;

    function setUp() public virtual {
        owner = vm.addr(ownerPk);
        singleton = new Safe();
        proxyFactory = new SafeProxyFactory();
        identity = new MockIdentityRegistryV3();
        usdg = new AllowanceZooToken();
        puller = new MockPuller();
        pingTarget = new MockPingTarget();

        moduleV2 = new PolypadSessionKeyModuleV2();
        moduleV3 = new PolypadSessionKeyModuleV3();
        safeV2 = _deployWallet(address(moduleV2), 1);
        safeV3 = _deployWallet(address(moduleV3), 2);
        usdg.mint(safeV2, 1_000_000_000_000);
        usdg.mint(safeV3, 1_000_000_000_000);
        vm.deal(safeV3, 10 ether);
    }

    function _deployWallet(address module, uint256 salt) internal returns (address) {
        PolypadAgent4337Module agent4337 = new PolypadAgent4337Module(ENTRYPOINT, module);
        PolypadPaymaster pm = new PolypadPaymaster(ENTRYPOINT, address(this));
        PolypadWalletFactoryV2 factory = new PolypadWalletFactoryV2(
            address(singleton),
            address(proxyFactory),
            module,
            address(agent4337),
            address(identity),
            address(usdg),
            address(pm)
        );
        address[] memory tokens = new address[](2);
        tokens[0] = address(usdg);
        tokens[1] = address(0);
        PolypadSessionKeyModuleV2.DailyCap[] memory caps = new PolypadSessionKeyModuleV2.DailyCap[](2);
        caps[0] = PolypadSessionKeyModuleV2.DailyCap(DAILY_CAP);
        caps[1] = PolypadSessionKeyModuleV2.DailyCap(1 ether);
        // USDG itself must be allowlisted for normal USDG transfers (as on
        // the live wallets): this is exactly the precondition of H1.
        address[] memory allowed = new address[](4);
        allowed[0] = address(usdg);
        allowed[1] = recipient;
        allowed[2] = address(puller);
        allowed[3] = address(pingTarget);
        PolypadWalletFactoryV2.PolicyInput memory policy = PolypadWalletFactoryV2.PolicyInput({
            expiry: block.timestamp + 90 days,
            startHour: 0,
            endHour: 0,
            tokens: tokens,
            caps: caps,
            allowedTargets: allowed
        });
        vm.prank(owner);
        return factory.createWalletCustom(owner, backup, agentKey, policy, salt);
    }

    function _execV2(bytes memory data) internal {
        vm.prank(agentKey);
        moduleV2.execute(safeV2, address(usdg), 0, data, PolypadSessionKeyModuleV2Op.Call);
    }

    function _execV3(address to, uint256 value, bytes memory data) internal {
        vm.prank(agentKey);
        moduleV3.execute(safeV3, to, value, data, PolypadSessionKeyModuleV3Op.Call);
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 1 days;
    }
}

