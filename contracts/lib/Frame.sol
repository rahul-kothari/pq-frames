// SPDX-License-Identifier: MIT
pragma solidity ^0.8.37;

/// @title Frame: the EIP-8141 instructions an account needs, as Solidity functions.
/// @notice EIP-8141 at commit 4ac9c0fd, the text hegota-devnet-0 runs. Compile with `solc/build.sh` and
///         `--evm-version osaka+eip8141+eip7851`.
/// @dev All functions are `internal`, so the opcodes compile into the calling contract. That matters for
///      `approve`: APPROVE acts on the account whose code runs it.
library Frame {
    /// Protocol verifiers: claim-only addresses. Only a PROOF frame can run them; any call to one halts.
    address internal constant SECP256K1_VERIFIER = 0x00000000000000000000000000000000000081A1;
    address internal constant P256_VERIFIER = 0x00000000000000000000000000000000000081A2;
    address internal constant LEANSPHINCS_VERIFIER = 0x00000000000000000000000000000000000081a3;

    /// APPROVE scopes.
    uint256 internal constant SCOPE_PAYMENT = 1;
    uint256 internal constant SCOPE_EXECUTION = 2;
    uint256 internal constant SCOPE_EXECUTION_AND_PAYMENT = 3;

    /// TXPARAM ids.
    uint256 internal constant TX_SIG_HASH = 0x08;
    uint256 internal constant TX_CURRENT_FRAME = 0x0a;

    /// FRAMEPARAM ids.
    uint256 internal constant FRAME_ALLOWED_SCOPE = 0x06;

    /// The canonical signature hash: what the transaction's signers signed.
    function sigHash() internal view returns (bytes32 h) {
        assembly {
            h := txparam(TX_SIG_HASH)
        }
    }

    /// Whether a PROOF frame of this transaction proved that `key` authorized `message` under `verifier`.
    /// The protocol checked the proof before any other frame ran, so this is a lookup (3 gas).
    /// Pass a `verifier` you trust: any contract can act as a verifier.
    function hasClaim(address verifier, bytes32 key, bytes32 message) internal view returns (bool proven) {
        assembly {
            proven := hasclaim(verifier, key, message)
        }
    }

    /// The approval scope the current frame's flags allow.
    function allowedScope() internal view returns (uint256 scope) {
        assembly {
            scope := frameparam(txparam(TX_CURRENT_FRAME), FRAME_ALLOWED_SCOPE)
        }
    }

    /// Approves the transaction for `scope` and ends the frame, like RETURN with no data.
    function approve(uint256 scope) internal {
        assembly {
            approve(0, 0, scope)
        }
    }
}
