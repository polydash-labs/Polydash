// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPaymaster} from "@account-abstraction/contracts/interfaces/IPaymaster.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IStakeManager} from "@account-abstraction/contracts/interfaces/IStakeManager.sol";

/// @dev Minimal factory-v2 interface — only what the paymaster reads.
interface IWalletFactoryV2ForPaymaster {
    function isPolypadWallet(address wallet) external view returns (bool);
}

/// @title PolypadPaymaster
/// @notice ERC-4337 paymaster (EntryPoint v0.7) that sponsors gas in NATIVE
///         ETH ONLY for Polypad agent wallets (v2). There is no ERC-20
///         gas-token path anywhere in this design: gas is ETH on Robinhood
///         Chain and on Base, per Jon's requirement (Nov 21, 2026).
///
///         Sponsorship is CAPPED, not open-ended:
///         - per-wallet daily cap (default 0.0005 ETH),
///         - global daily cap (default 0.002 ETH),
///         - only wallets created by the v2 factory are sponsored,
///         - an owner kill-switch (`active`, default FALSE).
///
///         Funding: the owner sends ETH to this contract, then deposits it
///         into the EntryPoint (`depositToEntryPoint`). The EntryPoint
///         charges the paymaster's deposit for each sponsored UserOp; this
///         contract only does the CAP ACCOUNTING (validate checks the caps,
///         postOp records the actual gas cost). Deployed UNFUNDED with
///         `active == false` — Jon funds it separately (recommended
///         initial funding 0.01 ETH per chain; see the v2 design doc).
///
/// @dev Security notes:
///      - `validatePaymasterUserOp` RESERVES `maxCost` against the caps
///        (M-02 fix, Nov 22, 2026): it writes `spent += maxCost` and
///        `postOp` settles the reservation with the actual gas cost. The
///        EntryPoint validates ALL ops in a bundle before executing any,
///        so a read-only validation lets every op in a bundle pass against
///        the same stale `spent` and breach the caps; with the
///        reservation, sequential validations in one bundle see each
///        other's reservations and a would-be-breaching op fails
///        validation (fail-closed, whole bundle reverts). Bundlers
///        simulate ops individually, so an op that passes simulation may
///        fail on-chain validation when bundled with others — that is
///        the correct fail-closed direction. A failed bundle rolls the
///        reservations back with the rest of the transaction.
///      - `postOp` charges the ACTUAL gas cost even when the UserOp itself
///        reverted — the gas was consumed, so the paymaster still pays.
///      - The owner can withdraw the EntryPoint deposit at any time
///        (`withdrawFromEntryPoint`); withdrawing while `active` just makes
///        future validations fail on the deposit check.
///      - Day = block.timestamp / 1 days (UTC boundary).
contract PolypadPaymaster is IPaymaster, Ownable {
    /// @notice The EntryPoint this paymaster works with (v0.7).
    address public immutable entryPoint;
    /// @notice The v2 factory; only its wallets are sponsored.
    IWalletFactoryV2ForPaymaster public factory;

    /// @notice Kill-switch. Default false; the owner enables it after
    ///         funding the EntryPoint deposit.
    bool public active;
    /// @notice Max gas (wei) sponsored per wallet per day.
    uint256 public perWalletDailyCap;
    /// @notice Max gas (wei) sponsored across all wallets per day.
    uint256 public globalDailyCap;

    /// @notice wallet => day index => sponsored gas (wei) so far.
    mapping(address => mapping(uint256 => uint256)) public spentDaily;
    /// @notice day index => sponsored gas (wei) across all wallets.
    mapping(uint256 => uint256) public spentGlobalDaily;

    event SponsorshipUsed(address indexed wallet, uint256 indexed day, uint256 actualGasCost);
    event CapsUpdated(uint256 perWalletDailyCap, uint256 globalDailyCap);
    event FactoryUpdated(address indexed factory);
    event ActiveUpdated(bool active);
    event DepositedToEntryPoint(uint256 amount);
    event WithdrawnFromEntryPoint(address indexed to, uint256 amount);

    error NotEntryPoint();
    error SponsorshipInactive();
    error NotSponsoredWallet();
    error CapExceeded();
    error InsufficientDeposit();

    /// @notice Default caps: 0.0005 ETH per wallet per day, 0.002 ETH
    ///         global per day (owner-configurable via setCaps).
    constructor(address _entryPoint, address _factory) Ownable(msg.sender) {
        if (_entryPoint == address(0) || _factory == address(0)) revert();
        entryPoint = _entryPoint;
        factory = IWalletFactoryV2ForPaymaster(_factory);
        perWalletDailyCap = 0.0005 ether;
        globalDailyCap = 0.002 ether;
        active = false;
    }

    /// @notice Accept ETH (for funding the EntryPoint deposit).
    receive() external payable {}

    // ---- Owner config ----

    function setCaps(uint256 _perWalletDailyCap, uint256 _globalDailyCap) external onlyOwner {
        perWalletDailyCap = _perWalletDailyCap;
        globalDailyCap = _globalDailyCap;
        emit CapsUpdated(_perWalletDailyCap, _globalDailyCap);
    }

    /// @notice Point the paymaster at a (new) v2 factory — e.g. after a
    ///         factory redeploy. Only the owner may change it.
    function setFactory(address _factory) external onlyOwner {
        if (_factory == address(0)) revert();
        factory = IWalletFactoryV2ForPaymaster(_factory);
        emit FactoryUpdated(_factory);
    }

    function setActive(bool _active) external onlyOwner {
        active = _active;
        emit ActiveUpdated(_active);
    }

    /// @notice Move ETH from this contract into the EntryPoint deposit
    ///         (the EntryPoint charges sponsored gas from the deposit).
    function depositToEntryPoint(uint256 amount) external onlyOwner {
        IStakeManager(entryPoint).depositTo{value: amount}(address(this));
        emit DepositedToEntryPoint(amount);
    }

    /// @notice Withdraw from the EntryPoint deposit back to an address.
    function withdrawFromEntryPoint(address payable to, uint256 amount) external onlyOwner {
        IStakeManager(entryPoint).withdrawTo(to, amount);
        emit WithdrawnFromEntryPoint(to, amount);
    }

    // ---- IPaymaster ----

    /// @notice Validate a sponsored UserOp. Reverts to deny sponsorship.
    ///         Reserves `maxCost` against the per-wallet and global caps
    ///         (M-02 fix): the reservation is settled by `postOp` with the
    ///         actual gas cost, so caps cannot be breached within a bundle.
    ///         NOTE: validation WRITES storage (two `spent += maxCost`
    ///         reservations, ~44k gas cold on first touch per wallet per
    ///         day), so the bundler MUST set paymasterVerificationGasLimit
    ///         high enough — ~65k cold, ~30k warm. A 50k budget fails
    ///         closed either way: AA33 (paymaster out of gas) on a cold
    ///         first validation of the day, AA36 once the global cap slot
    ///         is warm. The repo's tests use 80k.
    function validatePaymasterUserOp(PackedUserOperation calldata userOp, bytes32, uint256 maxCost)
        external
        returns (bytes memory context, uint256 validationData)
    {
        if (msg.sender != entryPoint) revert NotEntryPoint();
        if (!active) revert SponsorshipInactive();
        if (!factory.isPolypadWallet(userOp.sender)) revert NotSponsoredWallet();
        uint256 day = block.timestamp / 1 days;
        if (spentDaily[userOp.sender][day] + maxCost > perWalletDailyCap) revert CapExceeded();
        if (spentGlobalDaily[day] + maxCost > globalDailyCap) revert CapExceeded();
        if (IStakeManager(entryPoint).balanceOf(address(this)) < maxCost) revert InsufficientDeposit();
        // Reserve maxCost now; postOp replaces the reservation with the
        // actual cost. Sequential validations in one bundle see prior
        // reservations, so a breaching op fails here (fail-closed).
        spentDaily[userOp.sender][day] += maxCost;
        spentGlobalDaily[day] += maxCost;
        context = abi.encode(userOp.sender, maxCost);
        validationData = 0; // valid, no time bounds
    }

    /// @notice Settle a validation reservation with the ACTUAL gas cost
    ///         after the UserOp runs (or reverts — the gas was consumed
    ///         either way). The unused part of the reservation is refunded;
    ///         if the actual cost somehow exceeds the reservation, the
    ///         difference is charged. Validation and postOp run in the same
    ///         transaction, so the day cannot change between them.
    function postOp(PostOpMode, bytes calldata context, uint256 actualGasCost, uint256)
        external
    {
        if (msg.sender != entryPoint) revert NotEntryPoint();
        (address wallet, uint256 reserved) = abi.decode(context, (address, uint256));
        uint256 day = block.timestamp / 1 days;
        if (actualGasCost >= reserved) {
            spentDaily[wallet][day] += (actualGasCost - reserved);
            spentGlobalDaily[day] += (actualGasCost - reserved);
        } else {
            uint256 refund = reserved - actualGasCost;
            spentDaily[wallet][day] -= refund;
            spentGlobalDaily[day] -= refund;
        }
        emit SponsorshipUsed(wallet, day, actualGasCost);
    }
}
