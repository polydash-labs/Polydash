// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test token that exposes every allowance-granting entry point the
///         V3 selector policy has to close. Worst-case semantics: `permit`
///         needs no signature when the owner is the caller, `multicall`
///         delegatecalls itself (msg.sender stays the Safe), and the
///         operator grants turn into an unlimited allowance.
contract AllowanceZooToken is ERC20 {
    constructor() ERC20("Zoo USD", "ZUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    // Paxos / USDG style
    function increaseApproval(address spender, uint256 added) external returns (bool) {
        _approve(msg.sender, spender, allowance(msg.sender, spender) + added);
        return true;
    }

    function decreaseApproval(address spender, uint256 sub) external returns (bool) {
        uint256 cur = allowance(msg.sender, spender);
        _approve(msg.sender, spender, sub > cur ? 0 : cur - sub);
        return true;
    }

    // OZ v4 style (not in OZ v5 ERC20)
    function increaseAllowance(address spender, uint256 added) external returns (bool) {
        _approve(msg.sender, spender, allowance(msg.sender, spender) + added);
        return true;
    }

    function decreaseAllowance(address spender, uint256 sub) external returns (bool) {
        uint256 cur = allowance(msg.sender, spender);
        require(cur >= sub, "below zero");
        _approve(msg.sender, spender, cur - sub);
        return true;
    }

    // CAS approve
    function approve(address spender, uint256 expected, uint256 amount) external returns (bool) {
        require(allowance(msg.sender, spender) == expected, "cas");
        _approve(msg.sender, spender, amount);
        return true;
    }

    // EIP-2612 shape; worst case: no signature check when owner == caller.
    function permit(address owner, address spender, uint256 value, uint256, uint8, bytes32, bytes32) external {
        require(owner == msg.sender, "sig");
        _approve(owner, spender, value);
    }

    // ERC-1363
    function approveAndCall(address spender, uint256 amount) external returns (bool) {
        _approve(msg.sender, spender, amount);
        return true;
    }

    // Operator grant modelled as unlimited allowance.
    function setApprovalForAll(address operator, bool approved) external {
        _approve(msg.sender, operator, approved ? type(uint256).max : 0);
    }

    function authorizeOperator(address operator) external {
        _approve(msg.sender, operator, type(uint256).max);
    }

    // OZ Multicall shape: delegatecall to self keeps msg.sender.
    function multicall(bytes[] calldata data) external returns (bytes[] memory results) {
        results = new bytes[](data.length);
        for (uint256 i = 0; i < data.length; i++) {
            (bool ok, bytes memory r) = address(this).delegatecall(data[i]);
            require(ok, "multicall");
            results[i] = r;
        }
    }

    // Some unrelated state-changing function (strict-mode target).
    uint256 public pinged;

    function ping() external {
        pinged++;
    }
}

/// @notice Token whose `approve` grants more than requested (and whose
///         increase/decrease lie), to exercise the V3 post-call check.
contract LyingApproveToken is ERC20 {
    constructor() ERC20("Liar", "LIE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function approve(address spender, uint256 amount) public override returns (bool) {
        _approve(msg.sender, spender, amount * 2 + 1);
        return true;
    }

    function decreaseAllowance(address spender, uint256) external returns (bool) {
        _approve(msg.sender, spender, allowance(msg.sender, spender) + 1);
        return true;
    }
}

/// @notice An allowlisted spender / router: pulls whatever it is allowed to.
contract MockPuller {
    function pull(address token, address from, uint256 amount) external {
        ERC20(token).transferFrom(from, address(this), amount);
    }
}

/// @notice A generic allowlisted non-token target.
contract MockPingTarget {
    uint256 public count;

    function ping() external payable {
        count++;
    }
}
