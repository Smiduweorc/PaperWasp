#!/bin/sh
# Runs the end-to-end tests of one family in its image:
#   run.sh FAMILY FIXTURES_DIR OUT_DIR [go test flags]
# FIXTURES_DIR holds one small file per input format, named like png.png, and pairs.json.
set -eu
family=$1 fixtures=$(realpath "$2") out=$(realpath "$3")
shift 3
worker=$(realpath "$(dirname "$0")/../..")

cd "$worker"
CGO_ENABLED=0 go test -c -tags e2e -o "$out/e2e.test" ./internal/e2e
CGO_ENABLED=0 go test -c -tags e2e -o "$out/sandbox.test" ./internal/sandbox
exec docker run --rm --name "paperwasp-e2e-$family" --network none --read-only \
	--tmpfs /tmp:uid=10001,gid=10001,mode=700,size=200m --tmpfs /scratch:uid=10001,gid=10001,mode=700,size=1500m \
	--cap-drop ALL --security-opt no-new-privileges --security-opt systempaths=unconfined \
	--security-opt apparmor=unconfined \
	--security-opt "seccomp=$worker/seccomp.json" --memory 3g --memory-swap 3g --pids-limit 1024 \
	--volume "$fixtures:/fixtures:ro" --volume "$out:/out" \
	--env "FAMILY=$family" --env FIXTURES=/fixtures --env OUT=/out \
	--entrypoint sh "paperwasp-worker-$family" -c '/out/sandbox.test "$@"; first=$?; /out/e2e.test "$@" && exit $first' run -test.v "$@"
