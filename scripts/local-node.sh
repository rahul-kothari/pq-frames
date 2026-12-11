#!/usr/bin/env bash
# Runs a one-node local chain with a client that hegota-devnet-0 runs: ethrex, from the image
# ethpandaops/ethrex:hegota-devnet-0, in dev mode (it produces its own blocks). Genesis: ethrex's
# fixtures/genesis/l1-hegota.json (chain id 9, every fork through Hegota active from block 0).
#
#   scripts/local-node.sh          start (RPC on http://127.0.0.1:8545)
#   scripts/local-node.sh stop     stop and delete the chain
#   scripts/local-node.sh logs     follow the node's logs
#
# Needs Docker. Set DOCKER="sudo docker" if your user is not in the docker group.
set -euo pipefail

docker=${DOCKER:-docker}
image=ethpandaops/ethrex:hegota-devnet-0
ethrex_commit=df3370366b7f593e914e5805b511837f57c3e2e0
name=pq-frames-ethrex
dir=$(cd "$(dirname "$0")/.." && pwd)/.local-node

case "${1:-start}" in
  stop) $docker rm -f "$name" >/dev/null && echo "stopped $name"; exit ;;
  logs) exec $docker logs -f "$name" ;;
  start) ;;
  *) echo "usage: $0 [start|stop|logs]" >&2; exit 2 ;;
esac

mkdir -p "$dir"
if [ ! -f "$dir/genesis.json" ]; then
  curl -fsSL -o "$dir/genesis.json" \
    "https://raw.githubusercontent.com/lambdaclass/ethrex/$ethrex_commit/fixtures/genesis/l1-hegota.json"
fi

$docker pull -q "$image" >/dev/null
$docker rm -f "$name" >/dev/null 2>&1 || true
$docker run -d --name "$name" -p 127.0.0.1:8545:8545 -v "$dir/genesis.json:/genesis.json:ro" "$image" \
  --dev --network /genesis.json --http.addr 0.0.0.0 --http.port 8545 --datadir /data >/dev/null

for _ in $(seq 30); do
  if curl -fs -X POST -H 'content-type: application/json' \
      --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' http://127.0.0.1:8545 >/dev/null; then
    echo "local node up: http://127.0.0.1:8545 ($($docker run --rm "$image" --version | head -1))"
    exit 0
  fi
  sleep 1
done
echo "error: the node did not answer within 30s; see: $0 logs" >&2
exit 1
