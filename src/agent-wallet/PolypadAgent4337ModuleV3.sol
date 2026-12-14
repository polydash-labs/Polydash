// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity ^0.8.24;

import {HandlerContext} from "@safe-global/safe-contracts/contracts/handler/HandlerContext.sol";
import {CompatibilityFallbackHandler} from "@safe-global/safe-contracts/contracts/handler/CompatibilityFallbackHandler.sol";
import {IAccount} from "@account-abstraction/contracts/interfaces/IAccount.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {_packValidationData} from "@account-abstraction/contracts/core/Helpers.sol";
import {UserOperationLib} from "@account-abstraction/contracts/core/UserOperationLib.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {PolypadSessionKeyModuleV2} from "./PolypadSessionKeyModuleV2.sol";

/// @dev Minimal Safe interface — only what this module calls. Signatures
///      match Safe v1.3.0 and v1.4.1.
interface ISafe4337 {
    function execTransactionFromModule(address to, uint256 value, bytes memory data, uint8 operation)
        external
        returns (bool success);
    function execTransactionFromModuleReturnData(address to, uint256 value, bytes memory data, uint8 operation)
        external
        returns (bool success, bytes memory returnData);
    function checkSignatures(bytes32 dataHash, bytes memory data, bytes memory signatures) external view;
    function getThreshold() external view returns (uint256);
}

/// @dev Minimal session-key module v2 interface — only what this module
///      reads for agent-key validation.
interface ISessionKeyModuleV2 {
    function agentKeyOf(address safe) external view returns (address);
    function isKeyActive(address safe, address key) external view returns (bool);
}

/**
 * @title PolypadAgent4337ModuleV3 - ERC-4337 support for Polypad agent wallets.
 *
 * @notice V3 = PolypadAgent4337Module (deployed 0x49F4…c8E5) plus ONE change,
 *         for use with PolypadSessionKeyModuleV3 (review N1, Polydash
 *         Blockchain Security, Dec 5, 2026): an AGENT-KEY UserOp may not
 *         make the Safe pay the EntryPoint prefund. In the original, the
 *         Safe paid `missingAccountFunds` for agent ops at a gas price the
 *         agent key chose, outside the session-key ETH cap, so a key with an
 *         ETH cap of 0 could still move Safe ETH to a colluding bundler.
 *         V3 reverts `validateUserOp` with `AgentOpMustNotPrefund()` when an
 *         agent op has `missingAccountFunds > 0`. Agent ops therefore need
 *         either a paymaster (e.g. the Polypad paymaster, which applies its
 *         own per-wallet and global daily caps) or an EntryPoint deposit the
 *         OWNER put there for the Safe (`EntryPoint.depositTo(safe)`), which
 *         is an explicit, owner-sized gas budget. The owner path is
 *         unchanged (owner ops still self-fund as in the canonical module).
 *         No paymaster address is hard-coded, so a paymaster redeploy does
 *         not require redeploying this module.
 *         Review round 2 (Dec 5, 2026): agent ops are also bounded to
 *         maxFeePerGas <= 1 gwei and a required prefund <= 0.0005 ETH
 *         (constants `MAX_AGENT_OP_MAX_FEE_PER_GAS`, `MAX_AGENT_OP_PREFUND`),
 *         so a key cannot burn an owner-funded deposit or a paymaster budget
 *         through an inflated gas price. Owner ops are not limited.
 *
 * @dev (original notes follow)
 *
 * @dev FORK of Safe's canonical Safe4337Module (safe-global/safe-modules,
 *      modules/4337/contracts/Safe4337Module.sol, v0.3.0, audited, LGPL-3.0).
 *      The canonical code is reproduced verbatim below except for ONE
 *      addition: an agent-key validation path (see `_validateSignatures` /
 *      `_agentKeyFor` / `_validateAgentSignature`).
 *
 *      Why the fork: the canonical module validates UserOperations against
 *      the Safe OWNERS via `checkSignatures`. The agent session key is NOT a
 *      Safe owner, so an agent-key-signed UserOp would fail validation.
 *      The canonical module alone would give the OWNER a 4337 path, but not
 *      the agent — and AI agents are the target audience. This fork keeps
 *      the owner path byte-identical in behavior and adds an agent path:
 *      a UserOp whose callData runs the session-key module's
 *      `executeVia4337` is validated by recovering the agent key's ECDSA
 *      signature over the SafeOp hash and checking it against the key
 *      registered in the v2 module. The v2 module re-enforces the full
 *      policy (allowlist, daily cap, expiry, freeze) at execution time.
 *
 *      The contract is both a module and fallback handler (as canonical):
 *      the EntryPoint calls `validateUserOp` on the Safe, the Safe's
 *      fallback forwards it here; `executeUserOp` runs via
 *      `execTransactionFromModule`.
 *
 *      Security considerations (canonical, unchanged):
 *      - The module is limited to the entry point address specified in the
 *        constructor.
 *      - The user operation hash is signed by the Safe owner(s) — or, on
 *        the agent path, by the registered agent key — and validated here.
 *      - The user operation is not allowed to execute any other function
 *        than `executeUserOp` and `executeUserOpWithErrorString`.
 *      - Replay protection is handled by the entry point.
 *
 * @custom:security-contact bounty@safe.global (canonical code)
 */
contract PolypadAgent4337ModuleV3 is IAccount, HandlerContext, CompatibilityFallbackHandler {
    using UserOperationLib for PackedUserOperation;

    /**
     * @notice The EIP-712 type-hash for the domain separator used for verifying Safe operation signatures.
     *
     * @dev keccak256("EIP712Domain(uint256 chainId,address verifyingContract)") = 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218
     *
     */
    bytes32 private constant DOMAIN_SEPARATOR_TYPEHASH = 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218;

    /**
     * @notice The EIP-712 type-hash for a SafeOp, representing the structure of a User Operation for the Safe.
     *
     *  {address} safe - The address of the safe on which the operation is performed.
     *
     *  {uint256} nonce - A unique number associated with the user operation, preventing replay attacks by ensuring each operation is unique.
     *
     *  {bytes} initCode - The packed encoding of a factory address and its factory-specific data for creating a new Safe account.
     *
     *  {bytes} callData - The bytes representing the data of the function call to be executed.
     *
     *  {uint128} verificationGasLimit - The maximum amount of gas allowed for the verification process.
     *
     *  {uint128} callGasLimit - The maximum amount of gas allowed for executing the function call.
     *
     *  {uint256} preVerificationGas - The amount of gas allocated for pre-verification steps before executing the main operation.
     *
     *  {uint128} maxPriorityFeePerGas - The maximum priority fee per gas that the user is willing to pay for the transaction.
     *
     *  {uint128} maxFeePerGas - The maximum fee per gas that the user is willing to pay for the transaction.
     *
     *  {bytes} paymasterAndData - The packed encoding of a paymaster address and its paymaster-specific data for sponsoring the user operation.
     *
     *  {uint48} validAfter - A timestamp representing from when the user operation is valid.
     *
     *  {uint48} validUntil - A timestamp representing until when the user operation is valid, or 0 to indicated "forever".
     *
     *  {address} entryPoint - The address of the entry point that will execute the user operation.
     *
     * @dev When validating the user operation, the signature timestamps are pre-pended to the signature bytes. Equal to:
     * keccak256(
     *     "SafeOp(address safe,uint256 nonce,bytes initCode,bytes callData,uint128 verificationGasLimit,uint128 callGasLimit,uint256 preVerificationGas,uint128
     * maxPriorityFeePerGas,uint128 maxFeePerGas,bytes paymasterAndData,uint48 validAfter,uint48 validUntil,address entryPoint)"
     * ) = 0xc03dfc11d8b10bf9cf703d558958c8c42777f785d998c62060d85a4f0ef6ea7f
     *
     */
    bytes32 private constant SAFE_OP_TYPEHASH = 0xc03dfc11d8b10bf9cf703d558958c8c42777f785d998c62060d85a4f0ef6ea7f;

    /**
     * @dev A structure used internally for manually encoding a Safe operation for when computing the EIP-712 struct hash.
     *
     */
    struct EncodedSafeOpStruct {
        bytes32 typeHash;
        address safe;
        uint256 nonce;
        bytes32 initCodeHash;
        bytes32 callDataHash;
        uint128 verificationGasLimit;
        uint128 callGasLimit;
        uint256 preVerificationGas;
        uint128 maxPriorityFeePerGas;
        uint128 maxFeePerGas;
        bytes32 paymasterAndDataHash;
        uint48 validAfter;
        uint48 validUntil;
        address entryPoint;
    }

    /**
     * @notice An error indicating that the entry point used when deploying a new module instance is invalid.
     *
     */
    error InvalidEntryPoint();

    /**
     * @notice An error indicating that the caller does not match the Safe in the corresponding user operation.
     *
     * @dev This indicates that the module is being used to validate a user operation for a Safe that did not directly
     * call this module.
     *
     */
    error InvalidCaller();

    /**
     * @notice An error indicating that the call validating or executing a user operation was not called by the
     * supported entry point contract.
     *
     */
    error UnsupportedEntryPoint();

    /**
     * @notice An error indicating that the user operation `callData` does not correspond to one of the two supported
     * execution functions: `executeUserOp` or `executeUserOpWithErrorString`.
     *
     */
    error UnsupportedExecutionFunction(bytes4 selector);

    /**
     * @notice An error indicating that the user operation failed to execute successfully.
     *
     * @dev The contract reverts with this error when `executeUserOp` is used instead of bubbling up the original revert
     * data. When bubbling up revert data is desirable, `executeUserOpWithErrorString` should be used instead.
     *
     */
    error ExecutionFailed();

    /**
     * @notice An error indicating that the session-key module used when deploying a new module instance is invalid.
     *
     */
    error InvalidSessionKeyModule();
    /// @notice V3 (review N1): agent-key ops must be sponsored by a paymaster
    ///         or covered by an existing EntryPoint deposit.
    error AgentOpMustNotPrefund();
    /// @notice V3 (review round 2): an agent-key op set maxFeePerGas above
    ///         `MAX_AGENT_OP_MAX_FEE_PER_GAS`.
    error AgentOpFeeTooHigh(uint256 maxFeePerGas);
    /// @notice V3 (review round 2): an agent-key op's required prefund
    ///         ((verification + call + paymaster verification + paymaster
    ///         postOp + preVerification gas) * maxFeePerGas, the same
    ///         formula as EntryPoint v0.7) is above `MAX_AGENT_OP_PREFUND`.
    error AgentOpPrefundTooHigh(uint256 requiredPrefund);

    /// @notice Highest maxFeePerGas an agent-key op may set: 1 gwei, about
    ///         50x the Robinhood Chain gas price seen on Dec 5, 2026
    ///         (about 0.02 gwei).
    uint256 public constant MAX_AGENT_OP_MAX_FEE_PER_GAS = 1 gwei;

    /// @notice Highest required prefund an agent-key op may have: 0.0005 ETH.
    ///         Bounds what one agent op can cost an owner-funded EntryPoint
    ///         deposit or a paymaster, whoever pays.
    uint256 public constant MAX_AGENT_OP_PREFUND = 0.0005 ether;

    /**
     * @notice The address of the EntryPoint contract supported by this module.
     *
     */
    address public immutable SUPPORTED_ENTRYPOINT;

    /**
     * @notice The address of the Polypad session-key module v2 whose agent
     *         keys may sign UserOperations on the agent path.
     *
     */
    address public immutable SESSION_KEY_MODULE;

    constructor(address entryPoint, address sessionKeyModule) {
        if (entryPoint == address(0)) {
            revert InvalidEntryPoint();
        }
        if (sessionKeyModule == address(0)) {
            revert InvalidSessionKeyModule();
        }

        SUPPORTED_ENTRYPOINT = entryPoint;
        SESSION_KEY_MODULE = sessionKeyModule;
    }

    /**
     * @notice Validates the call is initiated by the entry point.
     *
     */
    modifier onlySupportedEntryPoint() {
        if (_msgSender() != SUPPORTED_ENTRYPOINT) {
            revert UnsupportedEntryPoint();
        }

        _;
    }

    /**
     * @notice Validates a user operation provided by the entry point.
     *
     * @inheritdoc IAccount
     *
     */
    function validateUserOp(
        PackedUserOperation calldata userOp,
        bytes32,
        uint256 missingAccountFunds
    ) external onlySupportedEntryPoint returns (uint256 validationData) {
        address payable safeAddress = payable(userOp.sender);

        // The entry point address is appended to the calldata by the Safe in the `FallbackManager` contract,
        // following ERC-2771. Because of this, the relayer may manipulate the entry point address, therefore
        // we have to verify that the sender is the Safe specified in the userOperation.
        if (safeAddress != msg.sender) {
            revert InvalidCaller();
        }

        // We check the execution function signature to make sure the entry point can't call any other function
        // and make sure the execution of the user operation is handled by the module
        bytes4 selector = bytes4(userOp.callData);

        if (selector != this.executeUserOp.selector && selector != this.executeUserOpWithErrorString.selector) {
            revert UnsupportedExecutionFunction(selector);
        }

        // The userOp nonce is validated in the entry point (for 0.6.0+), therefore we will not check it again
        validationData = _validateSignatures(userOp);

        // V3 (review round 2): fee and prefund ceilings for agent-key ops,
        // whoever pays (paymaster, owner deposit). Owner ops are unaffected.
        bool isAgentOp = _enforceAgentOpLimits(userOp);

        // We trust the entry point to set the correct prefund value, based on the operation params
        // We need to perform this even if the signature is not valid, else the simulation function of the entry point will not work.
        if (missingAccountFunds != 0) {
            // V3 (review N1): never pay the prefund from the Safe for an
            // agent-key op. Owner ops are unaffected.
            if (isAgentOp) revert AgentOpMustNotPrefund();
            // We intentionally ignore errors in paying the missing account funds, as the entry point is responsible for
            // verifying the prefund has been paid. This behaviour matches the reference base account implementation.
            ISafe4337(safeAddress).execTransactionFromModule(SUPPORTED_ENTRYPOINT, missingAccountFunds, "", 0);
        }
    }

    /**
     * @dev V3 (review round 2). For an agent-key op, reverts when
     *      maxFeePerGas > MAX_AGENT_OP_MAX_FEE_PER_GAS or the EntryPoint
     *      v0.7 required prefund > MAX_AGENT_OP_PREFUND. The fee is checked
     *      first so the prefund product cannot overflow. Returns whether the
     *      op is an agent-key op.
     */
    function _enforceAgentOpLimits(PackedUserOperation calldata userOp) internal view returns (bool isAgentOp) {
        (, isAgentOp) = _agentKeyFor(userOp);
        if (!isAgentOp) return false;
        uint256 maxFee = userOp.unpackMaxFeePerGas();
        if (maxFee > MAX_AGENT_OP_MAX_FEE_PER_GAS) revert AgentOpFeeTooHigh(maxFee);
        uint256 requiredGas =
            userOp.unpackVerificationGasLimit() + userOp.unpackCallGasLimit() + userOp.preVerificationGas;
        if (userOp.paymasterAndData.length != 0) {
            requiredGas += userOp.unpackPaymasterVerificationGasLimit() + userOp.unpackPostOpGasLimit();
        }
        uint256 requiredPrefund = requiredGas * maxFee;
        if (requiredPrefund > MAX_AGENT_OP_PREFUND) revert AgentOpPrefundTooHigh(requiredPrefund);
    }

    /**
     * @notice Executes a user operation provided by the entry point.
     *
     * @param to Destination address of the user operation.
     * @param value Ether value of the user operation.
     * @param data Data payload of the user operation.
     * @param operation Operation type of the user operation.
     *
     */
    function executeUserOp(address to, uint256 value, bytes memory data, uint8 operation) external onlySupportedEntryPoint {
        if (!ISafe4337(msg.sender).execTransactionFromModule(to, value, data, operation)) {
            revert ExecutionFailed();
        }
    }

    /**
     * @notice Executes a user operation provided by the entry point and returns error message on failure.
     *
     * @param to Destination address of the user operation.
     * @param value Ether value of the user operation.
     * @param data Data payload of the user operation.
     * @param operation Operation type of the user operation.
     *
     */
    function executeUserOpWithErrorString(address to, uint256 value, bytes memory data, uint8 operation) external onlySupportedEntryPoint {
        (bool success, bytes memory returnData) = ISafe4337(msg.sender).execTransactionFromModuleReturnData(to, value, data, operation);

        if (!success) {
            // solhint-disable-next-line no-inline-assembly
            assembly ("memory-safe") {
                revert(add(returnData, 0x20), mload(returnData))
            }
        }
    }

    /**
     * @notice Computes the 32-byte domain separator used in EIP-712 signature verification for Safe operations.
     *
     * @return domainSeparatorHash The EIP-712 domain separator hash for this contract.
     *
     */
    function domainSeparator() public view returns (bytes32 domainSeparatorHash) {
        domainSeparatorHash = keccak256(abi.encode(DOMAIN_SEPARATOR_TYPEHASH, block.chainid, this));
    }

    /**
     * @notice Returns the 32-byte Safe operation hash to be signed by owners for the specified ERC-4337 user operation.
     *
     * @dev The Safe operation timestamps are pre-pended to the signature bytes as `abi.encodePacked(validAfter, validUntil, signatures)`.
     *
     * @param userOp The ERC-4337 user operation.
     * @return operationHash Operation hash.
     *
     */
    function getOperationHash(PackedUserOperation calldata userOp) external view returns (bytes32 operationHash) {
        (bytes memory operationData, , , ) = _getSafeOp(userOp);

        operationHash = keccak256(operationData);
    }

    /**
     * @notice Checks if the signatures length is correct and does not contain additional bytes. The function does not
     * check the integrity of the signature encoding, as this is expected to be checked by the {Safe} implementation
     * of {checkSignatures}.
     *
     * @dev Safe account has two types of signatures: EOA and Smart Contract signatures. While the EOA signature is
     * fixed in size, the Smart Contract signature can be of arbitrary length. If appropriate length checks are not
     * performed during the signature verification then a malicious bundler can pad additional bytes to the signatures
     * data and make the account pay more gas than needed for user operation validation and reach the
     * `verificationGasLimit`. _checkSignaturesLength ensures that the signatures data cannot be longer than the
     * canonical encoding of Safe signatures, thus setting a strict upper bound on how long the signatures bytes can
     * be, greatly limiting a malicious bundler's ability to pad signature bytes. However, there is an edge case that
     * `_checkSignaturesLength` function cannot detect.
     *
     * Signatures data for Smart Contracts contains a dynamic part that is encoded as:
     *      {32-bytes signature length}{bytes signature data}
     *
     * A malicious bundler can manipulate the field(s) storing the signature length and pad additional bytes to the
     * dynamic part of the signatures which will make `_checkSignaturesLength` to return true.  In such cases, it is
     * the responsibility of the Safe signature validator implementation, as an account owner, to check for additional
     * bytes.
     *
     * @param signatures Signatures data.
     * @param threshold Signer threshold for the Safe account.
     * @return isValid True if length check passes, false otherwise.
     *
     */
    function _checkSignaturesLength(bytes calldata signatures, uint256 threshold) internal pure returns (bool isValid) {
        uint256 maxLength = threshold * 0x41;

        // Make sure that `signatures` bytes are at least as long as the static part of the signatures for the specified
        // threshold (i.e. we have at least 65 bytes per signer). This avoids out-of-bound access reverts when decoding
        // the signature in order to adhere to the ERC-4337 specification.
        if (signatures.length < maxLength) {
            return false;
        }

        for (uint256 i = 0; i < threshold; i++) {
            // Each signature is 0x41 (65) bytes long, where fixed part of a Safe contract signature is encoded as:
            //      {32-bytes signature verifier}{32-bytes dynamic data position}{1-byte signature type}
            // and the dynamic part is encoded as:
            //      {32-bytes signature length}{bytes signature data}
            //
            // For each signature we check whether or not the signature type is 0 (contract signature).
            // If it is, we need to read the length of the contract signature bytes from the signature data, and add it
            // to the maximum signatures length.
            //
            // In order to keep the implementation simpler, and unlike in the length check above, we intentionally
            // revert here on out-of-bound bytes array access as well as arithmetic overflow, as you would have to
            // **intentionally** build invalid `signatures` data to trigger these conditions. Furthermore, there are no
            // security issues associated with reverting in these cases, just not optimally following the ERC-4337
            // standard (specifically: "SHOULD return `SIG_VALIDATION_FAILED` (and not revert) on signature mismatch").
            uint256 signaturePos = i * 0x41;

            uint8 signatureType = uint8(signatures[signaturePos + 0x40]);

            if (signatureType == 0) {
                uint256 signatureOffset = uint256(bytes32(signatures[signaturePos + 0x20:]));
                uint256 signatureLength = uint256(bytes32(signatures[signatureOffset:]));

                maxLength += 0x20 + signatureLength;
            }
        }

        isValid = signatures.length <= maxLength;
    }

    /**
     * @dev Validates that the user operation is correctly signed and returns an ERC-4337 packed validation data
     * of `validAfter || validUntil || authorizer`:
     *
     *  - `authorizer`: 20-byte address, 0 for valid signature or 1 to mark signature failure (this module does not make use of signature aggregators).
     *  - `validUntil`: 6-byte timestamp value, or zero for "infinite". The user operation is valid only up to this time.
     *  - `validAfter`: 6-byte timestamp. The user operation is valid only after this time.
     *
     * @param userOp User operation struct.
     * @return validationData An integer indicating the result of the validation.
     *
     */
    function _validateSignatures(PackedUserOperation calldata userOp) internal view returns (uint256 validationData) {
        (bytes memory operationData, uint48 validAfter, uint48 validUntil, bytes calldata signatures) = _getSafeOp(userOp);

        // POLYPAD ADDITION (agent path): if the UserOp executes the
        // session-key module's `executeVia4337`, the signer must be the
        // Safe's registered agent key — not a Safe owner. The v2 module
        // re-enforces the full policy at execution time.
        (address agentKey, bool isAgentOp) = _agentKeyFor(userOp);
        bool validSignature;
        if (isAgentOp) {
            validSignature = _validateAgentSignature(userOp, operationData, signatures, agentKey);
        } else {
            // Owner path (canonical, unchanged).
            // The `checkSignatures` function in the Safe contract does not force a fixed size on signature length.
            // A malicious bundler can pad the Safe operation `signatures` with additional bytes, causing the account to pay
            // more gas than needed for user operation validation (capped by `verificationGasLimit`).
            // `_checkSignaturesLength` ensures that there are no additional bytes in the `signature` than are required.
            validSignature = _checkSignaturesLength(signatures, ISafe4337(payable(userOp.sender)).getThreshold());

            try ISafe4337(payable(userOp.sender)).checkSignatures(keccak256(operationData), operationData, signatures) {} catch {
                validSignature = false;
            }
        }

        // The timestamps are validated by the entry point, therefore we will not check them again.
        validationData = _packValidationData(!validSignature, validUntil, validAfter);
    }

    /**
     * @notice POLYPAD ADDITION: checks whether a UserOp is an agent-key
     *         operation — i.e. its callData runs the session-key module's
     *         `executeVia4337` for the sender Safe — and returns the agent
     *         key named in the call.
     *
     * @dev Strict shape: execution function must be `executeUserOp` or
     *      `executeUserOpWithErrorString`; target must be the session-key
     *      module; value must be 0; operation must be Call; the inner data
     *      selector must be `executeVia4337`; the inner `safe` must be the
     *      UserOp sender. Anything else is NOT an agent op (it falls
     *      through to the owner path, where the agent key fails
     *      `checkSignatures` because it is not an owner).
     *
     */
    function _agentKeyFor(PackedUserOperation calldata userOp)
        internal
        view
        returns (address agentKey, bool isAgentOp)
    {
        bytes4 selector = bytes4(userOp.callData);
        if (selector != this.executeUserOp.selector && selector != this.executeUserOpWithErrorString.selector) {
            return (address(0), false);
        }
        (address to, uint256 value, bytes memory data, uint8 operation) =
            abi.decode(userOp.callData[4:], (address, uint256, bytes, uint8));
        if (to != SESSION_KEY_MODULE || value != 0 || operation != 0) {
            return (address(0), false);
        }
        if (data.length < 4) {
            return (address(0), false);
        }
        // `data` is bytes memory (it came out of abi.decode), so slices
        // are not available — read the selector and the (safe, key) args
        // with assembly. Layout of the inner call:
        //   [0:4] selector | [4:36] safe | [36:68] key | ...
        bytes4 innerSelector;
        address safe;
        address key;
        assembly ("memory-safe") {
            innerSelector := mload(add(data, 32))
            safe := mload(add(data, 36))
            key := mload(add(data, 68))
        }
        if (innerSelector != PolypadSessionKeyModuleV2.executeVia4337.selector) {
            return (address(0), false);
        }
        if (safe != userOp.sender) {
            return (address(0), false);
        }
        return (key, true);
    }

    /**
     * @notice POLYPAD ADDITION: validates an agent-key signature over the
     *         SafeOp hash. The signer must be the Safe's CURRENT registered
     *         agent key and the key must be active (exists, not expired,
     *         not frozen, inside its active window). The signature is a
     *         single 65-byte ECDSA signature over the RAW SafeOp hash
     *         (signed with `signHash`, no EIP-191 prefix).
     *
     */
    function _validateAgentSignature(
        PackedUserOperation calldata userOp,
        bytes memory operationData,
        bytes calldata signatures,
        address agentKey
    ) internal view returns (bool) {
        if (signatures.length != 65) return false;
        if (agentKey != ISessionKeyModuleV2(SESSION_KEY_MODULE).agentKeyOf(userOp.sender)) return false;
        if (!ISessionKeyModuleV2(SESSION_KEY_MODULE).isKeyActive(userOp.sender, agentKey)) return false;
        bytes32 opHash = keccak256(operationData);
        address signer = ECDSA.recover(opHash, signatures);
        return signer == agentKey;
    }

    /**
     * @dev Decodes an ERC-4337 user operation into a Safe operation.
     *
     * @param userOp The ERC-4337 user operation.
     * @return operationData Encoded EIP-712 Safe operation data bytes used for signature verification.
     * @return validAfter The timestamp the user operation is valid from.
     * @return validUntil The timestamp the user operation is valid until.
     * @return signatures The Safe owner signatures extracted from the user operation.
     *
     */
    function _getSafeOp(
        PackedUserOperation calldata userOp
    ) internal view returns (bytes memory operationData, uint48 validAfter, uint48 validUntil, bytes calldata signatures) {
        // Extract additional Safe operation fields from the user operation signature which is encoded as:
        // `abi.encodePacked(validAfter, validUntil, signatures)`
        {
            bytes calldata sig = userOp.signature;
            validAfter = uint48(bytes6(sig[0:6]));
            validUntil = uint48(bytes6(sig[6:12]));
            signatures = sig[12:];
        }

        // It is important that **all** user operation fields are represented in the `SafeOp` data somehow, to prevent
        // user operations from being submitted that do not fully respect the user preferences. The only exception is
        // the `signature` bytes. Note that even `initCode` needs to be represented in the operation data, otherwise
        // it can be replaced with a more expensive initialization that would charge the user additional fees.
        {
            // In order to work around Solidity "stack too deep" errors related to too many stack variables, manually
            // encode the `SafeOp` fields into a memory `struct` for computing the EIP-712 struct-hash. This works
            // because the `EncodedSafeOpStruct` struct has no "dynamic" fields so its memory layout is identical to the
            // result of `abi.encode`-ing the individual fields.
            EncodedSafeOpStruct memory encodedSafeOp = EncodedSafeOpStruct({
                typeHash: SAFE_OP_TYPEHASH,
                safe: userOp.sender,
                nonce: userOp.nonce,
                initCodeHash: keccak256(userOp.initCode),
                callDataHash: keccak256(userOp.callData),
                verificationGasLimit: uint128(userOp.unpackVerificationGasLimit()),
                callGasLimit: uint128(userOp.unpackCallGasLimit()),
                preVerificationGas: userOp.preVerificationGas,
                maxPriorityFeePerGas: uint128(userOp.unpackMaxPriorityFeePerGas()),
                maxFeePerGas: uint128(userOp.unpackMaxFeePerGas()),
                paymasterAndDataHash: keccak256(userOp.paymasterAndData),
                validAfter: validAfter,
                validUntil: validUntil,
                entryPoint: SUPPORTED_ENTRYPOINT
            });

            bytes32 safeOpStructHash;

            // solhint-disable-next-line no-inline-assembly
            assembly ("memory-safe") {
                // Since the `encodedSafeOp` value's memory layout is identical to the result of `abi.encode`-ing the
                // individual `SafeOp` fields, we can pass it directly to `keccak256`. Additionally, there are 14
                // 32-byte fields to hash, for a length of `14 * 32 = 448` bytes.
                safeOpStructHash := keccak256(encodedSafeOp, 448)
            }

            operationData = abi.encodePacked(bytes1(0x19), bytes1(0x01), domainSeparator(), safeOpStructHash);
        }
    }
}
