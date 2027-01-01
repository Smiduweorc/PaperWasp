# Running PaperWasp

How to install PaperWasp on one server with Docker Compose or on Kubernetes, and how to upgrade, back up, scale and repair it. Run the Compose commands in `deploy/compose`.

## Install on one server

You need:

- Docker 28 or later with Compose, and 8 cores and 16 GB of memory for all six workers. At rest, everything together uses about 2 GB, of which the virus scanner takes 1 GB.
- [gVisor](https://gvisor.dev/docs/user_guide/install/) registered in Docker as `runsc`, with the runtime argument `--host-uds=open`. Without that argument a worker cannot reach the virus scanner. Tested with gVisor release-20261231.0 and Docker 29.
- Three host names that point to the server: for the app, the admin panel and the files.
- A mail server, because people sign in with a code by email.

Create the settings and secrets. The script makes each secret once, never prints one, and refuses to run a second time.

```sh
APP_HOST=app.example.com ADMIN_HOST=admin.example.com FILES_HOST=files.example.com \
SMTP_URL=smtps://user:password@mail.example.com MAIL_FROM='PaperWasp <paperwasp@example.com>' \
./setup.sh
```

Then it asks for a backup, and nothing starts before you confirm it. Copy `secrets/all.env` to a safe place that is not this server, and keep it apart from the backups of the database. Without `SECRET_KEY` from that file, people have to set up their authenticators again and all webhooks are lost. To confirm, run `sha256sum all.env` on the copy and enter the first 8 characters. You can do that later with `./setup.sh --confirm-backup`. A script gives the code itself: `./setup.sh --confirm-backup CODE`.

`.env` holds the settings without secrets. Look at these before the first start:

- `WORKERS_NET` is `172.16.254`, the start of the addresses in the workers' own network. Docker's name service does not answer inside gVisor, so the services that workers need have fixed addresses there. Change it if your network uses the same range. Do not choose one from `172.17` to `172.31` or in `192.168`, because Docker gives those to other networks by itself.
- `TLS` is `internal`, which gives certificates that browsers do not trust. Set an email address to use Let's Encrypt, or put two files in `certs/` and set `TLS='/certs/tls.crt /certs/tls.key'`.
- Neither PaperWasp nor the proxy here limits calls for each network address. Codes are limited for each account. If the app can be reached from outside your network, put a proxy or firewall in front that limits calls to `/trpc/session.*` for each address.
- Administrators sign in to the user app with a code by email. Their authenticator works in the admin panel only, because the user app may not read it.
- If `docker compose up` stops with an error of `migrate`, such as a lock timeout, run it again. That is safe.
- `ADMIN_BIND` is `127.0.0.1`, so only the server itself reaches the admin panel, on port 8444. Set it to the server's address in your administrators' network. Never put it on the public address.

Build the images and start. If you have them in a registry, set `REGISTRY` and `VERSION` in `.env` and leave out the build. Then create the first owner:

```sh
docker compose build
docker compose up --detach
docker compose exec admin bun run src/cli/createOwner.ts --email ada@example.com --name "Ada"
```

The first start waits until the virus signatures are downloaded.

To try PaperWasp on a machine without gVisor, use `./setup.sh --trial`. Converters are then isolated by bubblewrap only, and the script does not ask for a backup. Use it with harmless files only.

Ubuntu 23.10 and later forbid the user namespaces that bubblewrap needs, and the workers then stop with `the sandbox does not hold`. For a trial there, allow them with `sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`. This applies to the whole machine until it restarts.

### Ubuntu, step by step

For Ubuntu 24.04 on a server of its own. Point the three host names to it first, and open ports 80 and 443.

1. Install [Docker from its own repository](https://docs.docker.com/engine/install/ubuntu/#install-using-the-repository), not Ubuntu's `docker.io`.

2. Install gVisor, and register it with the argument that the virus scan needs:

   ```sh
   curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" |
   	sudo tee /etc/apt/sources.list.d/gvisor.list
   sudo apt-get update && sudo apt-get install --yes runsc git
   sudo runsc install -- --host-uds=open
   sudo systemctl restart docker
   docker run --rm --runtime runsc hello-world
   ```

   The restart also restarts the other containers on the server. `/etc/docker/daemon.json` must now show `--host-uds=open`.

3. Get PaperWasp and run `setup.sh` as above. `TLS` with an email address gets certificates from Let's Encrypt:

   ```sh
   git clone https://github.com/Smiduweorc/PaperWasp.git && cd PaperWasp/deploy/compose
   TLS=you@example.com APP_HOST=... ADMIN_HOST=... FILES_HOST=... SMTP_URL=... MAIL_FROM=... ./setup.sh
   ```

   All three names need a public DNS record for that, the one of the admin panel too. The panel itself stays closed.

4. Confirm the backup of the secrets, then build, start and create the owner, as above.

5. Check it. `docker compose ps --all` shows every process as running or healthy, and `migrate`, `buckets` and `proxy-volume` as exited with 0. `docker compose logs worker-image` ends with `consuming`.

6. Open the admin panel through SSH. On your own computer, add `127.0.0.1 admin.example.com` to the hosts file, run `ssh -L 8444:127.0.0.1:8444 you@server` and open `https://admin.example.com:8444`.

7. Convert a file, then set up the [backup](#back-up) and the [alerts](#watch-it).

Docker opens its ports past `ufw`. Use the firewall of your hosting provider, or `PUBLIC_BIND` and `ADMIN_BIND`.

### The virus scan

ClamAV scans every file before it is converted. Pictures, sound and films go to it in overlapping pieces of 256 MiB, and those over that size are then read as a whole by YARA-X. Documents go to ClamAV as a whole, up to 2000 MiB. The admin panel has the settings for this under Settings.

ClamAV keeps the file it scans in `/tmp`, so its container needs up to 2 GB of free disk for each document that is scanned at the same moment. It needs 1 GB of memory at rest and used 1.3 GB while it scanned a document of 2000 MiB and three pieces of 256 MiB at once. That document took 66 seconds. The limit is 3 GB, because Linux also counts the cached file. Keep `/tmp` on the disk: in memory, a large document alone would fill the limit.

To use your own YARA rules, put files ending in `.yar` in `rules/`, set `YARA_RULES_DIR=/etc/paperwasp/yara` in `.env` and run:

```sh
docker compose up --detach --force-recreate worker-image worker-document worker-media \
	worker-media-large worker-ebook worker-data
```

Your rules then apply to files of every size, which starts one more process for each file. A file that matches is refused as infected. A rule with a mistake stops the workers when they start. If the setting for the pattern scan is off in the admin panel, your rules are off too.

On Kubernetes, put the rules in the value `workers.yaraRules`.

To run without ClamAV, first switch off the virus scan in the admin panel, which needs a second administrator if there is one. Then set `SCAN=off` in `.env`, or `clamav.enabled: false` on Kubernetes, and stop the scanner:

```sh
docker compose stop clamd clamav-update
docker compose up --detach
```

In the other order, every conversion fails with `scan_failed`.

## What can reach what

| Process | Reaches | Has |
| --- | --- | --- |
| Workers | RabbitMQ, worker gateway, storage | A RabbitMQ user that reads its own queue |
| Worker gateway, dispatcher | PostgreSQL, RabbitMQ, storage | No key for sessions or stored secrets |
| Notifier | PostgreSQL, RabbitMQ, egress proxy | `SECRET_KEY`, to open webhook addresses |
| Sealer | PostgreSQL, storage | The only copy of the key that signs the audit trail |
| API | PostgreSQL, RabbitMQ, storage, mail server | Its own session key |
| Admin API | PostgreSQL, storage, mail server | Its own session key, and read access to the archive |

Limits of this setup:

- In Compose, the API and the Admin API can open any address outside, because Compose cannot limit a network to your mail server. Limit it in the server's firewall. The Helm chart does limit it.
- The audit archive is in the same storage as the files. Object Lock stops everybody, the storage administrator included, from changing or deleting a seal before its time. It does not stop somebody who can delete the disk. For that, use a storage with other administrators.
- Connections between the processes are not encrypted. On one server they stay inside Docker. On Kubernetes, use a network that encrypts them.

Every process must sign in to PostgreSQL as its own role, `paperwasp_api`, `paperwasp_gateway` and so on. The owner `paperwasp` is not bound by the row-level security that keeps departments apart. If you put a pooler such as PgBouncer in front of PostgreSQL, run it in session mode. In transaction mode, one request could see the departments of another.

## Upgrade

Make a backup first. Then set the new `VERSION` in `.env` and run:

```sh
docker compose pull --ignore-buildable
docker compose build
docker compose up --detach
```

Migrations run before the new processes start. If one fails, the new processes do not start. Read why with `docker compose logs migrate`.

To go back, set the old `VERSION` and run `docker compose up --detach`. Migrations are written to work with the version before them, so the database stays as it is.

## Back up

Back up the database first and the storage second. In the other order, the database knows seals that the archive lacks.

```sh
docker compose exec -T postgres pg_basebackup --username paperwasp --pgdata - \
	--format tar --wal-method fetch --checkpoint fast | gzip > database.tar.gz

docker compose stop storage-door storage
docker compose run --rm -T --no-deps --entrypoint tar storage -C /data -cf - . | gzip > storage.tar.gz
docker compose up --detach
```

Uploads and conversions wait or fail during the second step. RabbitMQ needs no backup, because everything in it is also in PostgreSQL. Keep the backups encrypted and somewhere else: they contain people's files.

Do not use `pg_dump`. The audit trail is ordered by PostgreSQL's transaction numbers, and a restored dump starts them again. The sealer then stops with `Was the database restored from a dump?`. Move to a new major version of PostgreSQL with `pg_upgrade`, for the same reason.

This gives you the state at the time of the backup. For recovery to any minute, archive the WAL with a tool such as pgBackRest. That has not been tested.

To run this every night and send it to another place, see [Back up with Duplicati](deploy-and-backup.md#back-up-with-duplicati).

## Restore

**This deletes the current database.** Put `.env` and `secrets/` back in place first if they are gone.

```sh
docker compose down
docker compose run --rm -T --no-deps --entrypoint sh postgres -c \
	'mkdir -p "$PGDATA" && cd "$PGDATA" && find . -mindepth 1 -delete && tar xzf -' < database.tar.gz
```

If the storage is lost too:

```sh
docker compose run --rm -T --no-deps --entrypoint sh storage -c \
	'cd /data && find . -mindepth 1 -delete && tar xzf -' < storage.tar.gz
```

The archive can now hold seals that are newer than the database. Nobody can remove them, and the sealer refuses to write over them. So the audit trail goes on in a new bucket, which gets a copy of all seals that the database knows:

```sh
./setup.sh --audit-bucket paperwasp-audit-2
docker compose run --rm continue-audit --from paperwasp-audit
docker compose up --detach --force-recreate
```

`--from` is the bucket you used until now, which is `AUDIT_BUCKET` in `secrets/all.env` before the first command. Do not leave out `--force-recreate`: the storage reads its permissions only when it starts, and without it the sealer stops with status 403. Save the new `secrets/all.env` in your safe place, because the bucket's name is in it.

Keep the old bucket. It is the only record of what happened between the backup and the restore. The step itself is recorded in the audit trail as `audit.archive_continued`.

Then check the chain in the admin panel under Audit, or without PaperWasp's server. Copy the archive and the public key that the sealer logs when it starts:

```sh
mkdir -p archive
docker run --rm --user "$(id -u):$(id -g)" --network paperwasp_files --env-file secrets/admin.env \
	--env RCLONE_S3_ENDPOINT=http://storage:9000 --env RCLONE_S3_PROVIDER=Other \
	--volume "$PWD/archive:/archive" --entrypoint sh rclone/rclone -c \
	'RCLONE_S3_ACCESS_KEY_ID=$AUDIT_S3_ACCESS_KEY RCLONE_S3_SECRET_ACCESS_KEY=$AUDIT_S3_SECRET_KEY \
	rclone copy ":s3:$AUDIT_BUCKET" /archive'
docker compose logs sealer --no-log-prefix | sed -n 's/.*"publicKey":"\([^"]*\)".*/\1/p' | tail -1 > audit.pub
```

Then run in `backend`:

```sh
bun run verify-audit --archive ../deploy/compose/archive --public-key ../deploy/compose/audit.pub
```

It prints `Seals 1 to 10 match.`, or names the first seal that does not.

## Change a secret

```sh
./setup.sh --rotate JWT_SECRET_API
docker compose up --detach --force-recreate
```

The second command restarts everything. Workers first finish the files they have, for up to five minutes. The names are in `secrets/all.env`:

| Name | What happens |
| --- | --- |
| `DB_PASSWORD_*` | Nothing else. For `DB_PASSWORD_OWNER`, PostgreSQL must be running |
| `AMQP_PASSWORD_*` | Nothing else |
| `S3_SECRET_*` | Download and upload links that are open stop working |
| `JWT_SECRET_API`, `JWT_SECRET_ADMIN` | Everybody signs in again. API keys go on working |
| `AUDIT_SIGNING_KEY` | New seals use the new key. The old public key is kept to check the old seals |
| `SECRET_KEY` | Refused. It encrypts authenticators and webhooks, and there is no tool yet that encrypts them again |

To change the mail server, edit `SMTP_URL` in `secrets/all.env`, run `./setup.sh --apply` and the second command above.

If `SECRET_KEY` has leaked, everything it protects has to be made again: each webhook secret and each authenticator.

## Scale

Workers are the first limit. Add slots or containers:

```sh
docker compose up --detach --no-recreate --scale worker-image=2 worker-image
```

Set `QUEUE_WINDOW` in `.env` to about twice the slots of one family. A larger number makes a small department wait longer behind a large batch, and a smaller one leaves workers without work.

Measured on a shared 6-core machine with 16 GB, converting 5.2 MB PNG files to JPEG:

| Image workers | Slots | Files a second |
| --- | --- | --- |
| 1 | 2 | 7 to 10 |
| 2 | 4 | 14 |

During a batch of 400 files from one department, 95% of the single files from another were done within 1.2 to 2.1 seconds. Other formats are much slower. Measure yours with two API keys from two departments:

```sh
BULK_DEPARTMENT=... BULK_KEY=... SMALL_DEPARTMENT=... SMALL_KEY=... \
bun deploy/loadtest/loadtest.ts --url https://app.example.com --file photo.png --to jpeg --bulk 400 --small 40
```

If this server fails, everything stops. Kubernetes can run PaperWasp on several.

## Kubernetes

The chart in `deploy/helm/paperwasp` needs Kubernetes 1.33 or later, a network plugin that enforces NetworkPolicies, and a volume that many nodes can read, for the virus signatures. PostgreSQL, RabbitMQ and the storage are yours to run.

It was installed in a one-node test cluster without gVisor, where a CSV file was converted and the network rules were tried out. The worker had to run privileged there, because a user namespace does not work inside that kind of cluster. gVisor makes that unnecessary on Docker, where the workers run without any privilege, but the chart itself has not been tried with gVisor. The Ingress objects, the autoscalers and KEDA were only checked against their schemas.

Prepare:

- PostgreSQL 19 with an empty database that belongs to the user in `paperwasp-migrate`. That user must be allowed to create roles.
- RabbitMQ 4.3 with one user for each process and worker family. `setup.sh` writes the exact permissions to `secrets/rabbitmq.json`.
- Two buckets, the second one with Object Lock, and a user for each row in the table below. `secrets/s3.json` shows what each may do.
- The Secrets. Run `setup.sh` on your own machine, change the host names in the `DATABASE_URL` and `AMQP_URL` lines, and create one Secret from each file:

```sh
kubectl create secret generic paperwasp-api --from-env-file=secrets/api.env
```

Remove the quotes around `SMTP_URL` first, because `kubectl` keeps them. The names are `paperwasp-` with `api`, `admin`, `gateway`, `dispatcher`, `notifier`, `sealer`, `migrate`, `buckets` (only with `buckets.create`) and `worker-image`, `worker-document`, `worker-media`, `worker-ebook`, `worker-data`.

Store `secrets/all.env` outside the cluster, as on one server, and then set `secretKeyBackedUp: true` in your values. Without that, the chart refuses to install.

`ci/example-values.yaml` is a complete example of the values. Then:

```sh
helm upgrade --install paperwasp deploy/helm/paperwasp --namespace paperwasp --values my-values.yaml
kubectl --namespace paperwasp exec deploy/paperwasp-admin -- \
	bun run src/cli/createOwner.ts --email ada@example.com --name "Ada"
```

Migrations run as a job before each install and upgrade. If the job fails, the release is not changed. `helm rollback paperwasp` brings back the previous version. If a new image cannot start, the old pods go on running.

Each worker pod runs its own virus scanner, which takes 1 GB of memory. Fewer pods with more slots waste less.

## Watch it

Each backend process serves `/metrics`, `/health` and `/ready` on port 9464, and each worker `/metrics`, `/healthz` and `/readyz` on port 9100. These ports are not published. `/ready` fails without PostgreSQL. `/health` does not, because a restart would not help.

`deploy/monitoring` has an example configuration for Prometheus, the alerts, and a Grafana dashboard. Prometheus is not part of the Compose file, because it would connect the closed networks. Attach yours to `paperwasp_metrics` and `paperwasp_workers`:

```sh
docker network connect paperwasp_metrics prometheus
docker network connect paperwasp_workers prometheus
```

On Kubernetes, set `network.metricsFrom` and give each target the label `process` or `queue` as in the example configuration. The alerts use them.

## When an alert fires

Start with the state and the log. Every log line is JSON, and errors have level 50.

```sh
docker compose ps --all
docker compose logs --since 15m --no-log-prefix api | grep '"level":50'
```

### Process down

If `migrate` or `buckets` did not exit with 0, nothing that depends on it starts: read its log. If a process restarts again and again, its last lines name the setting or the service that is missing. If `dispatcher` runs but its numbers are absent, it cannot read PostgreSQL.

The API connects to RabbitMQ when it starts. If RabbitMQ was down at that moment, live progress stays slow until you restart the API.

### Server errors

Each error in the log has a `requestId`, which the caller got too. `permission denied for table` means that the rights in the database are older than the code: run `docker compose up migrate`.

### Slow answers

Find what the database is busy with:

```sh
docker compose exec postgres psql --username paperwasp --command \
	"select pid, usename, state, now() - xact_start as age, left(query, 80) from pg_stat_activity where xact_start is not null order by age desc"
```

`select pg_cancel_backend(pid)` ends one query. If nothing stands out, look at the memory and the disk of the server.

### No worker

Read the log of the worker for that queue. `compile YARA rules` means that one of your own rules has a mistake; the line names the file. `the sandbox does not hold` means that Docker's security options for it were changed or that the kernel forbids user namespaces. Without `clamd`, workers do not take files. Files wait and are not lost.

### Long wait

Compare "Waiting, by queue" on the dashboard with the number of workers. If one department has sent a large batch, others still get their turn and nothing is wrong. If the queue has grown for hours, add workers.

### Lost attempts

A worker vanished with a file in hand. The file is tried again by itself. Look for the reason:

```sh
docker inspect paperwasp-worker-image-1 --format '{{.RestartCount}} {{.State.OOMKilled}}'
```

After `true`, lower the slots or raise `mem_limit`.

### Many failures

The dashboard shows the reasons in "Failed and lost attempts". `scan_failed` means that `clamd` does not run or is out of memory or disk, or that it was removed while the virus scan is still switched on in the admin panel. `infected` in large numbers after you added a YARA rule means that the rule matches too much. If one format fails after an upgrade, go back to the previous version.

### Dispatcher failures

The log names the kind of work that fails. `release` means that no new files reach the workers: check RabbitMQ. The other kinds catch up by themselves once the cause is gone.

### Files not deleted

Files are kept longer than the settings allow. `paperwasp_overdue_file_seconds` is how late the oldest one is. Check that the storage runs and has free space, and read the error in the log of the dispatcher. It tries again every 10 seconds, and passes over a file that fails.

### Infected file

A scan found something in an upload. The file is blocked and its conversion has failed. Find it in the audit trail as `file.quarantined`, and talk to the person who uploaded it. Many at once can also mean a new YARA rule that matches too much.

### Deliveries fail

For one receiver, look at its deliveries under Webhooks. For all of them, check the egress proxy with `docker compose logs egress`. It refuses private addresses. To allow a receiver inside your network, set `EGRESS_ARGS=--allow-address=10.1.2.3:443` in `.env`. If its certificate comes from your own authority, put that in `certs/ca.crt` and set `EXTRA_CA_FILE=/certs/ca.crt`.

### Audit not sealed

Do not change the database or the archive before you know the cause, because that can destroy evidence.

- The storage does not answer or is full: fix it. The sealer catches up.
- `The archive holds seal N, which the database lacks`: the database was restored to an earlier time. See Restore. If nobody restored it, treat it as an attack.
- `Was the database restored from a dump?`: restore a backup made as described above.

## When a server dies

On one server, install Docker on a new one, copy back `.env`, `secrets/` and the backups, and follow [Restore](#restore), with both the database and the storage. You lose what happened since the backup.

On Kubernetes, the pods start on another node. Files that were being converted there are tried again when the worker has been silent for 5 minutes. When only the worker process dies, RabbitMQ gives the file to another one at once.

Compose starts everything again after a reboot.

## Licences

PaperWasp is ISC. The images contain programs with other licences. If you give the images to others, you must also offer the source of these:

- `worker-document`: LibreOffice (MPL 2.0) and Pandoc (GPL 2 or later).
- `worker-media`: ffmpeg, in Debian's build, which is under the GPL.
- `worker-ebook`: Calibre (GPL 3).
- `clamd`: ClamAV (GPL 2).
- All workers contain YARA-X (BSD 3-clause).
- `worker-image`: libvips (LGPL 2.1 or later) and the libraries for HEIF, which contain patented methods in some countries.

Debian's packages keep their licence texts in `/usr/share/doc`. Those of the code built into PaperWasp are in `/app/THIRD_PARTY_NOTICES` and, in the workers, `/usr/local/share/paperwasp/THIRD_PARTY_NOTICES`. This list is not legal advice.
