#!/usr/bin/env bash
# Prepares the installation in this folder: makes every secret once and writes one file for
# each process with only what that process needs. Never prints a secret.
#
#   APP_HOST=app.example.com ADMIN_HOST=admin.example.com FILES_HOST=files.example.com \
#   SMTP_URL=smtps://user:password@mail.example.com MAIL_FROM='PaperWasp <paperwasp@example.com>' \
#   ./setup.sh
#
#   ./setup.sh --trial          the same, on a server without gVisor and without a backup
#   ./setup.sh --confirm-backup [CODE]    allows the start, once you have a copy of the secrets
#   ./setup.sh --rotate NAME    makes a new value for one name in secrets/all.env
#   ./setup.sh --apply          writes the files again after you edited secrets/all.env
#   ./setup.sh --audit-bucket NAME    goes on in another archive, after a restore
set -euo pipefail
umask 077
cd "$(dirname "$0")"

# Holds the settings until somebody has shown that there is a copy of the secrets.
readonly UNCONFIRMED=.env.unconfirmed
readonly PROCESSES="api admin gateway dispatcher notifier sealer"
readonly FAMILIES="image document media ebook data"
readonly STORAGE_USERS="setup files reviewer sealer auditor"

fail() {
	echo "setup.sh: $1" >&2
	exit 1
}

upper() { tr '[:lower:]' '[:upper:]' <<<"$1"; }
random() { openssl rand -hex 24; }
secret() { local name; name="$(upper "$1")"; echo "${!name:?missing in secrets/all.env}"; }

new_value() {
	case "$1" in
	DB_PASSWORD_* | AMQP_PASSWORD_* | S3_SECRET_*) random ;;
	JWT_SECRET_*) openssl rand -base64 48 ;;
	SECRET_KEY) openssl rand -base64 32 ;;
	AUDIT_SIGNING_KEY) openssl genpkey -algorithm ed25519 -outform DER | base64 -w0 ;;
	*) fail "$1 is not a secret that this script makes" ;;
	esac
}

public_key() {
	base64 -d <<<"$1" | openssl pkey -inform DER -pubout -outform DER | base64 -w0
}

make_secrets() {
	local name
	echo "SMTP_URL='$SMTP_URL'"
	for name in owner $PROCESSES; do echo "DB_PASSWORD_$(upper "$name")=$(random)"; done
	for name in api gateway dispatcher notifier $FAMILIES; do
		echo "AMQP_PASSWORD_$(upper "$name")=$(random)"
	done
	for name in $STORAGE_USERS; do echo "S3_SECRET_$(upper "$name")=$(random)"; done
	for name in JWT_SECRET_API JWT_SECRET_ADMIN SECRET_KEY AUDIT_SIGNING_KEY; do
		echo "$name=$(new_value "$name")"
	done
	echo "AUDIT_OLD_PUBLIC_KEYS="
	echo "AUDIT_BUCKET=paperwasp-audit"
}

# RabbitMQ stores base64(salt + sha256(salt + password)).
rabbitmq_hash() {
	local salt
	salt="$(openssl rand -hex 4 | sed 's/../\\x&/g')"
	{
		printf '%b' "$salt"
		printf '%b%s' "$salt" "$1" | openssl dgst -sha256 -binary
	} | base64 -w0
}

rabbitmq_user() { # name configure write read
	printf '{"name":"%s","password_hash":"%s","hashing_algorithm":"rabbit_password_hashing_sha256","tags":[]}\n' \
		"$1" "$(rabbitmq_hash "$(secret "amqp_password_${1#worker-}")")" >>"$tmp/users"
	printf '{"user":"%s","vhost":"/","configure":"%s","write":"%s","read":"%s"}\n' "$@" >>"$tmp/rights"
}

# "progress" is the exchange for live progress, amq.default the one that leads to every
# queue. Declaring a queue with a dead-letter exchange needs read on the queue itself.
write_rabbitmq() {
	local family
	rabbitmq_user api '^(progress|amq\\.gen.*)$' '^amq\\.gen.*$' '^(progress|amq\\.gen.*)$'
	rabbitmq_user gateway '^progress$' '^progress$' '^$'
	rabbitmq_user dispatcher '^(progress|notify|convert\\..+)$' '^amq\\.default$' '^(notify|convert\\..+)$'
	rabbitmq_user notifier '^(progress|notify)$' '^amq\\.default$' '^notify$'
	for family in $FAMILIES; do
		rabbitmq_user "worker-$family" '^$' '^$' "^convert\\\\.$family(-large)?\$"
	done
	printf '{"vhosts":[{"name":"/"}],"users":[%s],"permissions":[%s]}\n' \
		"$(paste -sd, "$tmp/users")" "$(paste -sd, "$tmp/rights")" >"$1/rabbitmq.json"
}

# Object Lock in compliance mode holds for all of them, "setup" included.
write_storage() {
	local files=paperwasp-files audit="$AUDIT_BUCKET" name actions
	for name in $STORAGE_USERS; do
		case "$name" in
		setup) actions='"Admin"' ;;
		files) actions="\"Read:$files\",\"Write:$files\",\"List:$files\"" ;;
		# For opening another person's file in the admin panel.
		reviewer) actions="\"Read:$files\"" ;;
		sealer) actions="\"Read:$audit\",\"Write:$audit\",\"List:$audit\",\"PutObjectRetention:$audit\",\"GetObjectRetention:$audit\",\"GetBucketObjectLockConfiguration:$audit\"" ;;
		auditor) actions="\"Read:$audit\",\"List:$audit\",\"GetObjectRetention:$audit\"" ;;
		esac
		printf '{"name":"%s","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":[%s]}\n' \
			"$name" "$name" "$(secret "s3_secret_$name")" "$actions"
	done | paste -sd, | sed 's/.*/{"identities":[&]}/' >"$1/s3.json"
}

database() { echo "DATABASE_URL=postgres://$1:$2@postgres/paperwasp"; }
storage() { printf '%sS3_ACCESS_KEY=%s\n%sS3_SECRET_KEY=%s\n' "$2" "$1" "$2" "$(secret "s3_secret_$1")"; }
broker() { echo "AMQP_URL=amqp://$1:$(secret "amqp_password_${1#worker-}")@rabbitmq"; }

# Rewrites every file in the folder $1 from its all.env.
write_files() {
	local dir="$1" name public
	set -a
	# shellcheck disable=SC1091
	. "$dir/all.env"
	set +a
	public="$(public_key "$AUDIT_SIGNING_KEY")${AUDIT_OLD_PUBLIC_KEYS:+,$AUDIT_OLD_PUBLIC_KEYS}"

	for name in $PROCESSES; do
		database "paperwasp_$name" "$(secret "db_password_$name")" >"$dir/$name.env"
	done
	for name in api gateway dispatcher notifier; do broker "$name" >>"$dir/$name.env"; done
	for name in api gateway dispatcher; do storage files "" >>"$dir/$name.env"; done
	for name in api admin notifier; do echo "SECRET_KEY=$SECRET_KEY" >>"$dir/$name.env"; done
	for name in api admin; do
		echo "JWT_SECRET=$(secret "jwt_secret_$name")" >>"$dir/$name.env"
		echo "SMTP_URL='$SMTP_URL'" >>"$dir/$name.env"
	done
	for name in $FAMILIES; do broker "worker-$name" >"$dir/worker-$name.env"; done
	{
		storage reviewer ""
		storage auditor AUDIT_
		echo "AUDIT_PUBLIC_KEYS=$public"
	} >>"$dir/admin.env"
	{
		storage sealer AUDIT_
		echo "AUDIT_PUBLIC_KEYS=$public"
		echo "AUDIT_SIGNING_KEY=$AUDIT_SIGNING_KEY"
	} >>"$dir/sealer.env"
	{ storage setup ""; storage setup AUDIT_; } >"$dir/buckets.env"
	echo "POSTGRES_PASSWORD=$DB_PASSWORD_OWNER" >"$dir/postgres.env"
	{
		database paperwasp "$DB_PASSWORD_OWNER"
		for name in $PROCESSES; do
			echo "DB_PASSWORD_$(upper "$name")=$(secret "db_password_$name")"
		done
	} >"$dir/migrate.env"

	for name in admin sealer buckets; do echo "AUDIT_BUCKET=$AUDIT_BUCKET" >>"$dir/$name.env"; done

	: >"$tmp/users"
	: >"$tmp/rights"
	write_rabbitmq "$dir"
	write_storage "$dir"
}

install_files() {
	mkdir -p secrets
	cp "$tmp"/new/* secrets/
	# Read inside their containers by users that are not you. The folder keeps others out.
	chmod 644 secrets/rabbitmq.json secrets/s3.json
}

write_settings() {
	local https="${HTTPS_PORT:-443}" admin="${ADMIN_PORT:-8444}" port="" admin_port=""
	[ "$https" = 443 ] || port=":$https"
	[ "$admin" = 443 ] || admin_port=":$admin"
	cat <<SETTINGS
# Written by setup.sh. No secrets: those are in secrets/.
VERSION=${VERSION:-dev}
APP_HOST=$APP_HOST
ADMIN_HOST=$ADMIN_HOST
FILES_HOST=$FILES_HOST
APP_URL=https://$APP_HOST$port
ADMIN_URL=https://$ADMIN_HOST$admin_port
FILES_URL=https://$FILES_HOST$port
MAIL_FROM='$MAIL_FROM'

# The addresses of this server that the proxy listens on.
PUBLIC_BIND=${PUBLIC_BIND:-0.0.0.0}
HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=$https
ADMIN_BIND=${ADMIN_BIND:-127.0.0.1}
ADMIN_PORT=$admin

# "internal": certificates from an authority of its own, for a trial. An email address: from
# Let's Encrypt. Or two files in certs/: "/certs/tls.crt /certs/tls.key"
TLS='${TLS:-internal}'

# runsc is gVisor, the second wall around the converters.
WORKER_RUNTIME=$1
ALLOW_SINGLE_ISOLATION=$2
IMAGE_SLOTS=2
# "off" leaves out ClamAV. Switch the virus scan off in the admin panel first.
SCAN=clamd
COMPOSE_PROFILES=\${SCAN}
# Set /etc/paperwasp/yara here to use your own rules in rules/*.yar.
YARA_RULES_DIR=
# The first three numbers of the workers' own network. Change them if your network uses them.
WORKERS_NET=${WORKERS_NET:-172.31.254}
# Tasks sent to one queue ahead of time: about twice the slots of its workers.
QUEUE_WINDOW=8
SETTINGS
}

# Compose refuses to start without .env, so this is what makes the backup compulsory. The code
# comes from the copy itself: saying "yes" would prove nothing.
confirm_backup() {
	local code="${1:-}" wanted
	[ -f "$UNCONFIRMED" ] || fail "there is no backup to confirm"
	wanted="$(sha256sum secrets/all.env | cut -c1-8)"

	if [ -z "$code" ]; then
		cat <<-'TEXT'

			Back up the secrets before the first start.

			Without SECRET_KEY, a backup of the database is of little use: everybody has to set up
			their authenticator again, and all webhooks are lost. Nobody can recover it for you.

			1. Copy secrets/all.env to a safe place that is not this server, such as a password
			   manager. Keep it apart from the backups of the database.
			2. Run this on the copy:  sha256sum all.env

		TEXT
		[ -t 0 ] || fail "nothing can start yet. Run: ./setup.sh --confirm-backup CODE"
		while [ "${code,,}" != "$wanted" ]; do
			[ -z "$code" ] || echo "That is not the code of this file. Is the copy complete?"
			read -rp "The first 8 characters it prints: " code || fail "not confirmed. Go on with: ./setup.sh --confirm-backup"
			code="${code:0:8}"
		done
	fi

	code="${code:0:8}"
	[ "${code,,}" = "$wanted" ] || fail "that is not the code of secrets/all.env. Is the copy complete?"
	mv "$UNCONFIRMED" .env
	echo "Ready. Now run: docker compose up --detach"
}

# Runs the given sed commands on all.env and writes all files again.
change() {
	cp -R secrets "$tmp/new"
	[ $# = 0 ] || sed -i "$@" "$tmp/new/all.env"
	write_files "$tmp/new"
	install_files
	echo "Done. Copy secrets/all.env to your safe place again."
	echo "Then run: docker compose up --detach --force-recreate"
}

rotate() {
	local name="$1" old value
	grep -q "^$name=" secrets/all.env || fail "there is no $name in secrets/all.env"
	[ "$name" != SECRET_KEY ] || fail "SECRET_KEY cannot be changed: docs/operations.md"
	if [ "$name" = AUDIT_SIGNING_KEY ]; then
		old="$(public_key "$(sed -n "s/^$name=//p" secrets/all.env)")"
		change -e "s|^AUDIT_OLD_PUBLIC_KEYS=|&$old,|; s|,\$||" -e "s|^$name=.*|$name=$(new_value "$name")|"
		return
	fi
	value="$(new_value "$name")"
	# The other roles get theirs from the migrate step, which signs in as the owner.
	if [ "$name" = DB_PASSWORD_OWNER ]; then
		docker compose exec -T postgres psql --quiet --username paperwasp \
			<<<"alter role paperwasp password '$value'"
	fi
	change -e "s|^$name=.*|$name=$value|"
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

case "${1:-}" in
--rotate | --audit-bucket | --apply)
	[ -f secrets/all.env ] || fail "nothing is installed here yet"
	[ "$1" = --apply ] || [ $# = 2 ] || fail "usage: ./setup.sh $1 NAME"
	case "$1" in
	--rotate) rotate "$2" ;;
	--audit-bucket) change -e "s|^AUDIT_BUCKET=.*|AUDIT_BUCKET=$2|" ;;
	--apply) change ;;
	esac
	exit
	;;
--confirm-backup)
	confirm_backup "${2:-}"
	exit
	;;
"" | --trial) ;;
*) fail "unknown option $1" ;;
esac

[ ! -e "$UNCONFIRMED" ] || fail "almost done. Go on with: ./setup.sh --confirm-backup"
[ ! -e .env ] && [ ! -e secrets ] || fail "already set up. Delete nothing: secrets/ opens your data"
for name in APP_HOST ADMIN_HOST FILES_HOST SMTP_URL MAIL_FROM; do
	[ -n "${!name:-}" ] || fail "set $name; the example is at the top of this file"
	[[ "${!name}" != *"'"* ]] || fail "$name must not contain '"
done

runtime=runsc single=false
if [ "${1:-}" = --trial ]; then
	runtime=runc single=true
elif [[ "$(docker info --format "{{json .Runtimes}}")" != *'"runsc"'* ]]; then
	fail "Docker has no gVisor (runsc). Install it, or use --trial for a test with harmless files"
fi

mkdir "$tmp/new"
make_secrets >"$tmp/new/all.env"
write_files "$tmp/new"
install_files
if [ "$single" = true ]; then
	write_settings "$runtime" "$single" >.env
	echo "Ready. This is a trial, so back up secrets/all.env before you keep anything in it."
	echo "Now run: docker compose up --detach"
	exit
fi
write_settings "$runtime" "$single" >"$UNCONFIRMED"
confirm_backup
