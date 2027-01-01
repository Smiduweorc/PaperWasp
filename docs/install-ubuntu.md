# Install PaperWasp on a fresh Ubuntu server

For Ubuntu 24.04 on a server of its own, with 8 cores and 16 GB of memory. Paste one block at a time and wait for each to finish. [Running PaperWasp](operations.md) explains the settings, upgrades and repairs.

Before you start, you need:

- Three host names that point to the server, such as `app.example.com`, `admin.example.com` and `files.example.com`
- Ports 80 and 443 open to the internet, for the certificates from Let's Encrypt
- A mail server, because people sign in with a code by email

Docker opens its ports past `ufw`. To close a port, use the firewall of your hosting provider.

## 1. Install Docker

```sh
sudo apt-get update && sudo apt-get install -y ca-certificates curl git gnupg openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Log out and back in, or the `docker` commands below are refused. Members of the group `docker` can do everything that root can.

## 2. Install gVisor

gVisor is the second wall around the converters. Without `--host-uds=open`, the workers cannot reach the virus scanner.

```sh
curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" | sudo tee /etc/apt/sources.list.d/gvisor.list
sudo apt-get update && sudo apt-get install -y runsc
sudo runsc install -- --host-uds=open
sudo systemctl restart docker
docker run --rm --runtime runsc hello-world
```

The last command prints "Hello from Docker!". The restart interrupts other containers on the server, if there are any.

## 3. Download PaperWasp

```sh
git clone https://github.com/Smiduweorc/PaperWasp.git ~/PaperWasp
cd ~/PaperWasp/deploy/compose
```

## 4. Enter your settings

Change the values before you paste:

```sh
export TLS=you@example.com
export APP_HOST=app.example.com
export ADMIN_HOST=admin.example.com
export FILES_HOST=files.example.com
export SMTP_URL='smtps://user:password@mail.example.com'
export MAIL_FROM='PaperWasp <paperwasp@example.com>'
```

`TLS` is the email address for Let's Encrypt. In the mail password, write characters such as `@`, `/` and `:` URL-encoded: `@` becomes `%40`.

## 5. Make the secrets

```sh
./setup.sh
```

It stops and asks for a code. Copy `secrets/all.env` to a safe place that is not this server, run `sha256sum all.env` on the copy and enter the first 8 characters.

## 6. Build and start

```sh
docker compose build
docker compose up --detach
docker compose ps --all
```

The first start waits for the virus signatures. In the end, `migrate`, `buckets` and `proxy-volume` have exited with 0 and everything else is running.

## 7. Make yourself the owner

Change the address and the name:

```sh
docker compose exec admin bun run src/cli/createOwner.ts --email you@example.com --name "Your Name"
```

Open `https://app.example.com`, sign in with the code from the email and convert a file.

## 8. Open the admin panel

It is closed to the internet. Run this on your own Linux or Mac computer and keep the window open:

```sh
echo '127.0.0.1 admin.example.com' | sudo tee -a /etc/hosts
ssh -L 8444:127.0.0.1:8444 you@your-server
```

Then open `https://admin.example.com:8444`.

## Next

- [Back up every night](deploy-and-backup.md)
- [Get alerts](operations.md#watch-it)
- [Upgrade](operations.md#upgrade)

If a worker does not start, see [No worker](operations.md#no-worker).
