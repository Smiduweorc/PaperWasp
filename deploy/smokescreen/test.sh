#!/bin/sh
# Builds the egress proxy and checks what it refuses. Needs Docker, curl and the internet.
set -eu

port="${PORT:-4751}"
image=paperwasp-smokescreen:test
container="paperwasp-smokescreen-test-$$"
failed=0

docker build --quiet --tag "$image" "$(dirname "$0")" >/dev/null
trap 'docker rm --force "$container" >/dev/null' EXIT
docker run --detach --name "$container" --read-only --cap-drop ALL \
	--publish "127.0.0.1:$port:4750" "$image" >/dev/null
sleep 1

# expect <status of CONNECT> <url>
expect() {
	got="$(curl --silent --output /dev/null --max-time 15 --noproxy '' \
		--proxy "http://127.0.0.1:$port" --write-out '%{http_connect}' "$2" || true)"

	if [ "$got" = "$1" ]; then
		echo "ok   $1 $2"
	else
		echo "FAIL $2: expected $1, got $got"
		failed=1
	fi
}

expect 200 https://example.com/
expect 407 https://127.0.0.1/
expect 407 https://10.0.0.1/
expect 407 https://10.255.255.255/
expect 407 https://172.17.0.1/
expect 407 https://192.168.1.1/
expect 407 https://169.254.169.254/
expect 407 "https://[::1]/"
expect 407 "https://[fd00::1]/"
expect 407 "https://[::ffff:10.0.0.1]/"
# Public names that point to private addresses.
expect 407 https://localtest.me/
expect 407 https://10.0.0.1.nip.io/
expect 407 https://169.254.169.254.nip.io/

exit "$failed"
