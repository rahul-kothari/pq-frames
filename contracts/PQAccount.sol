// SPDX-License-Identifier: MIT
pragma solidity ^0.8.37;

import {Frame} from "./lib/Frame.sol";

/// @title PQAccount: a smart account whose owner signs with leanSPHINCS, a post-quantum signature scheme.
/// @notice The owner's signatures never reach this contract. They travel in PROOF frames, the protocol checks them
///         before anything runs, and this account only tests the result with HASCLAIM. The account has three ways in:
///         - `verify()`: a VERIFY frame calls it when the account sends, or pays for, a frame transaction.
///         - `isValidSignature()`: ERC-1271, for apps such as Permit2 that accept signed messages from contracts.
///         - `transferEth()`: sends ETH the owner signed for. Permit2 moves tokens only, so ETH needs its own message.
///         In each case the transaction must carry the owner's signature over the message as a PROOF frame.
contract PQAccount {
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant ETH_TRANSFER_TYPEHASH =
        keccak256("EthTransfer(address to,uint256 amount,address spender,uint256 nonce,uint256 deadline)");
    bytes4 internal constant ERC1271_MAGIC_VALUE = 0x1626ba7e;
    bytes4 internal constant ERC1271_INVALID = 0xffffffff;

    /// The owner's key as leanSPHINCS claims name it. On hegota-devnet-0 that is keccak256 of the 36-byte public key.
    bytes32 public immutable ownerKey;

    /// The nonce the next ETH transfer must carry. Each signed transfer runs at most once.
    uint256 public ethTransferNonce;

    event EthTransferred(address indexed to, uint256 amount, address indexed spender, uint256 nonce);

    error NotSignedByOwner(bytes32 message);
    error Expired(uint256 deadline);
    error WrongNonce(uint256 got, uint256 expected);
    error EthTransferFailed();

    constructor(bytes32 ownerKey_) payable {
        ownerKey = ownerKey_;
    }

    receive() external payable {}

    /// @notice A VERIFY frame calls this. The frame runs read-only, before the execution frames.
    ///         It approves what the frame's flags allow: execution and payment when this account sends the
    ///         transaction, payment alone when it sponsors someone else's.
    function verify() external {
        bytes32 signed = Frame.sigHash();
        if (!Frame.hasClaim(Frame.LEANSPHINCS_VERIFIER, ownerKey, signed)) revert NotSignedByOwner(signed);
        Frame.approve(Frame.allowedScope());
    }

    /// @notice ERC-1271. `hash` is valid when this transaction carries a PROOF frame with the claim
    ///         (LEANSPHINCS_VERIFIER, ownerKey, hash). The signature bytes are not used: the proof is in the frame.
    ///         Outside a frame transaction that carries the proof, every hash is invalid.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        return Frame.hasClaim(Frame.LEANSPHINCS_VERIFIER, ownerKey, hash) ? ERC1271_MAGIC_VALUE : ERC1271_INVALID;
    }

    /// @notice Sends `amount` wei to `to`, if the owner signed this transfer for the caller (`spender`) with this
    ///         nonce. The caller pays the gas. The owner's signature is a PROOF frame of the caller's transaction:
    ///         claim (LEANSPHINCS_VERIFIER, ownerKey, ethTransferDigest(to, amount, msg.sender, nonce, deadline)).
    function transferEth(address payable to, uint256 amount, uint256 nonce, uint256 deadline) external {
        if (block.timestamp > deadline) revert Expired(deadline);
        if (nonce != ethTransferNonce) revert WrongNonce(nonce, ethTransferNonce);
        bytes32 digest = ethTransferDigest(to, amount, msg.sender, nonce, deadline);
        if (!Frame.hasClaim(Frame.LEANSPHINCS_VERIFIER, ownerKey, digest)) revert NotSignedByOwner(digest);

        ethTransferNonce = nonce + 1;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        emit EthTransferred(to, amount, msg.sender, nonce);
    }

    /// @notice The EIP-712 digest the owner signs for an ETH transfer. Its 0x1901 prefix keeps it apart from any
    ///         transaction's signature hash, so this signature can never approve a transaction.
    function ethTransferDigest(address to, uint256 amount, address spender, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(ETH_TRANSFER_TYPEHASH, to, amount, spender, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("PQAccount"), keccak256("1"), block.chainid, address(this))
        );
    }
}
