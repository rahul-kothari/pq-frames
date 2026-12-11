# solc for hegota-devnet-0

Stock Solidity cannot emit the EIP-8141 instructions. This repo compiles with the EIP-8141 fork of solc,
[chiranjeev13/solidity](https://github.com/chiranjeev13/solidity) at tag `v0.8.38-eip7906.0`, plus `hegota.patch`.

```sh
./solc/build.sh        # writes bin/solc
bin/solc --evm-version osaka+eip8141+eip7851 ...
```

The fork exposes each draft EIP as a suffix on `--evm-version`. Its EIP-8141 opcodes follow an older draft of the
EIP, the one bogota-devnet-2 runs. The patch moves them to the text hegota-devnet-0 runs (EIP-8141 at `4ac9c0fd`)
and adds EIP-7851:

| Byte | Fork (`+eip8141`) | With `hegota.patch` |
|---|---|---|
| `0xb4` | `sigparam(index, param)` | `hasclaim(verifier, key, msg)`: 1 if a PROOF frame proved the claim |
| `0xb5` | `sigdatacopy(...)` | not available: the current EIP has no `0xb5` |
| `0xa7` | none | `setselfdelegate(delegate)` with `+eip7851`: record `0xef0101 ‖ delegate` for this account, end the frame |
| `0xaa`, `0xb0`-`0xb3` | `approve`, `txparam`, `framedataload`, `framedatacopy`, `frameparam` | unchanged |

Why one byte cannot serve both meanings: solc counts an instruction's stack arguments without looking at the EVM
version (`libevmasm/AssemblyItem.cpp`), and `sigparam` takes 2 arguments where `hasclaim` takes 3. So the patched
build follows the current EIP only. Use the unpatched fork for bogota-devnet-2.

Build needs git, CMake ≥ 3.21, a C++20 compiler and Boost ≥ 1.83. On Ubuntu:

```sh
sudo apt-get install build-essential cmake libboost-filesystem-dev libboost-program-options-dev libboost-test-dev
```

The build takes about 15 minutes on 2 cores (12 minutes measured on a 2-core arm64 VM). `JOBS=n` sets the parallelism.
