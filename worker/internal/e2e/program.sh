#!/bin/sh
# Runs TestWholeProgram: the image worker with a real RabbitMQ and ClamAV. Needs the images
# paperwasp-worker-image and paperwasp-clamd.
#   program.sh FIXTURES_DIR OUT_DIR [go test flags]
set -eu
fixtures=$(realpath "$1") out=$(realpath "$2")
shift 2
worker=$(realpath "$(dirname "$0")/../..")
root=$(dirname "$worker")
name=paperwasp-program

stop() {
	docker rm --force --volumes "$name-rabbitmq" "$name-clamd" "$name-worker" "$name-test" >/dev/null 2>&1 || true
	docker volume rm "$name-socket" >/dev/null 2>&1 || true
	docker network rm "$name" >/dev/null 2>&1 || true
}
trap stop EXIT
stop

cd "$worker"
CGO_ENABLED=0 go test -c -tags e2e -o "$out/e2e.test" ./internal/e2e
# The one signature this test needs, so that it downloads none: MD5, size and name of EICAR.
mkdir -p "$out/signatures"
echo "44d88612fea8a8f36de82e1278abb02f:68:EICAR" >"$out/signatures/test.hdb"
chmod -R a+rX "$out/signatures"

# The version in docker-compose.yml, so that it is written down once.
rabbitmq=$(sed -n 's/^ *image: \(rabbitmq:.*\)/\1/p' "$root/docker-compose.yml")
docker network create --internal "$name" >/dev/null
docker run --detach --name "$name-rabbitmq" --network "$name" --network-alias rabbitmq \
	--env RABBITMQ_DEFAULT_USER=test --env RABBITMQ_DEFAULT_PASS=test "$rabbitmq" >/dev/null
docker run --detach --name "$name-clamd" --network none --volume "$name-socket:/run/clamav" \
	--volume "$out/signatures:/var/lib/clamav:ro" paperwasp-clamd >/dev/null

tries=60
# As its own user: root would create the cookie file first, and the server could not read it.
until docker exec --user rabbitmq "$name-rabbitmq" rabbitmq-diagnostics -q check_port_listener 5672 >/dev/null 2>&1; do
	tries=$((tries - 1))
	[ "$tries" -gt 0 ] || { docker logs "$name-rabbitmq"; exit 1; }
	sleep 1
done

docker run --detach --name "$name-worker" --network "$name" --read-only \
	--tmpfs /scratch:uid=10001,gid=10001,mode=700,size=500m --volume "$name-socket:/run/clamav" \
	--cap-drop ALL --security-opt no-new-privileges --security-opt systempaths=unconfined \
	--security-opt apparmor=unconfined \
	--security-opt "seccomp=$worker/seccomp.json" --memory 3g --pids-limit 1024 \
	--env AMQP_URL=amqp://test:test@rabbitmq --env GATEWAY_URL=http://fake:9000 \
	--env QUEUE=convert.image --env ALLOW_SINGLE_ISOLATION=true --env SCAN_MAX_BYTES=1000000 \
	paperwasp-worker-image >/dev/null

docker run --name "$name-test" --network "$name" --network-alias fake \
	--volume "$fixtures:/fixtures:ro" --volume "$out:/out" \
	--env FAMILY=image --env FIXTURES=/fixtures --env OUT=/out \
	--env AMQP_URL=amqp://test:test@rabbitmq --env FAKE_URL=http://fake:9000 \
	--entrypoint /out/e2e.test paperwasp-worker-image -test.run '^TestWholeProgram$' -test.v "$@" ||
	{ docker logs "$name-worker"; exit 1; }
