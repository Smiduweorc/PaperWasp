# Deploying and backing up PaperWasp

Which way to install it, and how to send backups to another place. The commands for installing, upgrading and restoring are in [Running PaperWasp](operations.md).

## Ways to deploy

| Way | For | You run yourself |
| --- | --- | --- |
| [Compose, trial](operations.md#install-on-one-server) (`./setup.sh --trial`) | Trying it with harmless files, without gVisor | A mail server |
| [Compose, one server](operations.md#install-on-one-server) | Small installations, up to about 5,000 conversions a day (an estimate) | gVisor, a mail server, three host names |
| [Kubernetes, Helm chart](operations.md#kubernetes) | More than one server, automatic scaling | PostgreSQL 19, RabbitMQ 4.3, S3 storage with Object Lock, a mail server |
| [Development](../README.md#work-on-it) | Changing the code | Bun and Docker |

Compose either builds the images on the server or, with `REGISTRY` and `VERSION` set in `.env`, pulls them from your registry.

The same images should also run on a managed container service, but the repository has no setup for one. The Helm chart has only been tried on a one-node test cluster without gVisor.

## What to back up

| What | Where it is | If you lose it |
| --- | --- | --- |
| Secrets | `deploy/compose/secrets/` | Authenticators have to be set up again and webhooks are lost |
| Settings | `deploy/compose/.env`, `certs/`, `rules/` | You have to write them again |
| Database | volume `postgres-data` | Everything: accounts, jobs, audit trail |
| Files and audit archive | volume `storage-data` | Uploads, results and sealed audit records |

RabbitMQ and the virus signatures need no backup. The volume `proxy-data` holds the proxy's certificates, which are made again. With `TLS=internal`, browsers then see a new authority.

## Back up with Duplicati

Do not point Duplicati at the Docker volumes. Copying the files of a running database or storage gives a backup that may not restore. Let a script write finished copies to a folder, and let [Duplicati](https://duplicati.com/) send that folder away.

These steps were run once with Duplicati on a small installation: export, backup, all volumes deleted, restore into an empty folder. Files, sign-in, webhooks and the audit trail worked afterwards. Large amounts of data have not been tried.

### 1. Export the database and files

Save this as `/usr/local/sbin/paperwasp-export`, make it executable and change the two paths if needed:

```bash
#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/paperwasp/deploy/compose
out=/var/backups/paperwasp
mkdir -p "$out"

# Database first, storage second.
docker compose exec -T postgres pg_basebackup --username paperwasp --pgdata - \
	--format tar --wal-method fetch --checkpoint fast | gzip >"$out/database.tmp"

trap 'docker compose up --detach' EXIT
docker compose stop storage-door storage
docker compose run --rm -T --no-deps --entrypoint tar storage -C /data -cf - . |
	gzip >"$out/storage.tmp"

mv "$out/database.tmp" "$out/database.tar.gz"
mv "$out/storage.tmp" "$out/storage.tar.gz"
```

Uploads and conversions wait or fail while the storage is copied. Run it at a quiet hour, for example from root's crontab:

```text
0 2 * * * /usr/local/sbin/paperwasp-export
```

The folder needs room for two copies of the database and the files, because the old export stays until the new one is complete. If a step fails, the old export stays as it is and PaperWasp starts again.

Duplicati uploaded nearly the whole export on every run, even when little had changed. Plan the schedule, the connection and the space at the destination for that.

Do not use `pg_dump`. The audit sealer [stops after a restored dump](operations.md#back-up).

### 2. Make two Duplicati jobs

| Job | Source | Schedule |
| --- | --- | --- |
| Data | `/var/backups/paperwasp` | After the export has finished |
| Secrets and settings | `secrets/`, `.env`, `certs/`, `rules/` | After each change |

The second job is in addition to the copy of `secrets/all.env` that `setup.sh` asks for before the first start.

Give the two jobs different destinations and passphrases. Whoever gets both the database and `SECRET_KEY` can read what it protects. Keep the passphrases somewhere other than this server.

Duplicati needs to run as a user that can read these folders. If it runs in a container, mount them read-only.

Let an alert reach you when the export or a job fails.

Duplicati can also start the script itself with `run-script-before-required`. Its [default timeout](https://docs.duplicati.com/automation-and-integration/scripts) is 60 seconds, too short for a large export.

### 3. Restore

1. Restore both jobs with Duplicati to an empty folder.
2. On a new server, install Docker and gVisor, and get the same version of PaperWasp. Build or pull its images.
3. Put `secrets/`, `.env`, `certs/` and `rules/` back into `deploy/compose`. Do not run `./setup.sh` without an option there, because this folder is already set up.
4. Follow [Restore](operations.md#restore) with `database.tar.gz` and `storage.tar.gz`, including the part about the new bucket for the audit trail.

Try this on a spare machine before you rely on it, and again from time to time.

## Other tools

restic, BorgBackup or Kopia can take the place of Duplicati in the same way: they pick up the export folder. None has been tried with PaperWasp.

To recover to any minute, archive the database's WAL with [pgBackRest](https://pgbackrest.org/). This has not been tested either.

## Back up on Kubernetes

The script above is for Compose. On Kubernetes the database and storage are yours, so use the tools made for them:

- PostgreSQL: physical backups with WAL archiving, not `pg_dump`.
- Storage: replication or backup of both buckets. Take the database copy first.
- Keep `secrets/all.env` and your Helm values outside the cluster, apart from the database backups.
