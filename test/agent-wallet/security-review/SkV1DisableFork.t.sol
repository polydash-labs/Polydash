// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Senior Engineer, review round 1 (V1): each V1 wallet has V1 0xEf35…B20e as its ONLY
// module, so the owner tx is Safe.disableModule(SENTINEL, V1) on the wallet itself.
// Fork-checks that this exact tx executes for every V1 wallet and the V1 key is dead
// afterwards (the setApprovalForAll gap from SkV1GapFork no longer works). Nothing signed.
import {Test} from "forge-std/Test.sol";

interface ISafeV1 {
    function execTransaction(
        address,
        uint256,
        bytes calldata,
        uint8,
        uint256,
        uint256,
        uint256,
        address,
        address,
        bytes memory
    ) external payable returns (bool);
    function getModulesPaginated(address, uint256) external view returns (address[] memory, address);
    function getOwners() external view returns (address[] memory);
}

interface IV1 {
    function execute(address, address, uint256, bytes calldata, uint8) external;
}

contract SkV1DisableFork is Test {
    address constant V1 = 0xEf35250C21308e7d8D57FF1c5a7A5cA5802fB20e;
    address constant PDGFUND = 0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef;

    function test_fork_V1_disableModule_allWallets() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        address[5] memory ws = [
            0xcE7fE4DC700F7f4928f8687a9BBe30a6A53d6a52,
            0x23C8DaB658e964832AB8869F72EC218D988f7A7E,
            0x36Ae6251c9F45fD71ea67B7E7cD01a10f522Fd7f,
            0x673C6760C881486610EB77D8CB1577F04cD17222,
            0x087c7c01229edf323A2b40dde472a8A2a6F0BDD5
        ];
        for (uint256 i; i < ws.length; i++) {
            (address[] memory m,) = ISafeV1(ws[i]).getModulesPaginated(address(1), 10);
            assertEq(m.length, 1);
            assertEq(m[0], V1);
            address owner = ISafeV1(ws[i]).getOwners()[0];
            bytes memory data = abi.encodeWithSignature("disableModule(address,address)", address(1), V1);
            bytes memory sig = abi.encodePacked(uint256(uint160(owner)), bytes32(0), uint8(1));
            vm.prank(owner);
            assertTrue(ISafeV1(ws[i]).execTransaction(ws[i], 0, data, 0, 0, 0, 0, address(0), address(0), sig));
            (m,) = ISafeV1(ws[i]).getModulesPaginated(address(1), 10);
            assertEq(m.length, 0);
        }
        // the V1 gap path is dead on 0x087c
        vm.prank(0x87865DeF2f1db8E8f4D0F07BD2D8bA719e82536A);
        vm.expectRevert();
        IV1(V1).execute(ws[4], PDGFUND, 0, abi.encodeWithSelector(bytes4(0xa22cb465), address(0xBEEF), true), 0);
    }
}
