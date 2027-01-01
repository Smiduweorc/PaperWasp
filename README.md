# PaperWasp

![PaperWasp logo](./assets/logo.png)

A self hostable file converter for organisations. People and programs upload pictures, documents, films, e-books and data, and get them back in another format. Each department keeps its files to itself.

## STOP! THIS IS PROBABLY NOT FOR YOU

If you are looking for a converter to self host at home for a relatively controlled audience, you are really better off with many of the existing alternatives around. I personally recommend [ConvertX](https://github.com/C4illin/ConvertX/).
If ConvertX's auth is still not enough for you, you can look into using a VPN to further gate the access and reduce the likelihood of discovery by an unknown party.
PaperWasp should only be used if you encounter the exact and specific problems that we do.

Examples of such problems:

- Many users pushing heavy workloads at once.
- You need structured control over all the accounts.
- Other programs need to interface with this.
- Webhooks to programmatically update some other service.

## Capability

- Reads 64 formats and writes 45, in 491 [conversions](#formats), with LibreOffice, FFmpeg, ImageMagick, Calibre, Pandoc and others. Each runs in a sandbox without network. Files can have up to 10 GB unless an administrator changes the limit.
- Scans uploads with ClamAV and YARA-X. Administrators set how, and which types are accepted.
- Has a web app, a REST API, signed webhooks and Discord messages.
- Has an admin panel with roles, approvals by a second person, usage figures and an audit trail that shows if somebody altered it.
- Signs people in with their email address and a code, by email or from an authenticator app. There are no passwords.

This is a single tenant system and this has not yet been vetted by security experts.
Any measurements here, (speed limit) are just estimates and have not been fully tested.

- [Install it on Ubuntu](docs/install-ubuntu.md)
- [Install and run it](docs/operations.md)
- [Use it from a program](docs/api.md)

## Formats

| From | To |
| --- | --- |
| PNG, JPEG, WebP, AVIF, TIFF, GIF, HEIC, SVG, BMP | PNG, JPEG, WebP, AVIF, TIFF, GIF |
| DOCX, DOC, ODT, RTF | PDF, DOCX, ODT, HTML, TXT |
| XLSX, XLS, ODS | PDF, XLSX, ODS, CSV |
| PPTX, PPT, ODP | PDF, PPTX, ODP |
| Markdown, HTML, reStructuredText, Org, LaTeX | DOCX, ODT, HTML, Markdown, TXT |
| PDF | TXT, or PNG and JPEG with one picture per page |
| MP4, MOV, MKV, WebM, AVI, TS, FLV, WMV, MPG, 3GP, OGV | MP4, MKV, WebM, MOV, AVI, TS, animated GIF, or only the sound as below |
| MP3, WAV, FLAC, OGG, Opus, M4A, AAC, AIFF, AC3, WMA, AMR, CAF, M4B, MKA | MP3, WAV, FLAC, OGG, Opus, M4A, AAC, AIFF, AC3, WMA |
| SRT, VTT, ASS subtitles | SRT, VTT, ASS |
| EPUB, MOBI, AZW3, FB2 | EPUB, MOBI, AZW3, PDF, TXT |
| JSON, JSON Lines, YAML, TOML, CSV, TSV, XML | JSON, JSON Lines, YAML, TOML, CSV, TSV, XML |

CI runs every one of them. The list is short on purpose, because each format is one more way in for a harmful file. If you need rare ones, [ConvertX](https://github.com/C4illin/ConvertX/) lists over a thousand.

## Work on it

You need Bun 1.5 and Docker.

```sh
bun install
cp backend/.env.example backend/.env
openssl rand -base64 48   # JWT_SECRET in backend/.env
openssl rand -base64 32   # SECRET_KEY in backend/.env
bun run db:up
bun run db:migrate
cd backend
bun run create-owner --email ada@example.com --name "Ada"
bun run dev               # http://localhost:3000, API description at /docs
METRICS_PORT=9465 bun run start:dispatcher  # in a second terminal
```

Codes arrive in Mailpit at <http://localhost:8025>.

Every process serves its metrics on port 9464. Give each one its own `METRICS_PORT` when several run on one machine, or the second logs that the port is taken and goes on without metrics.

## Check it

```sh
bun run lint && bun run test
```

`bun run help` lists all tasks. Each is defined once, in `scripts/tasks.sh`, and the git hooks and CI call that script. `lint` and `test` cover the Go worker too when Go is installed.

The tests use an in-process PostgreSQL and need no Docker. Those about database roles and row-level security are skipped, unless `TEST_POSTGRES_URL` names a PostgreSQL 19 server as its superuser. Those about a lost or emptied RabbitMQ need `TEST_AMQP_URL`. Two more sets run in CI, and here with the services of `bun run db:up`:

```sh
(cd frontend && bunx playwright install chromium)
frontend/e2e/run.sh       # both web apps in a browser
cd worker && AMQP_URL=amqp://paperwasp:paperwasp@localhost:5682 go test -tags e2e ./internal/queue
```

After changing `backend/src/db/schema.ts`, run `bun run db:generate`. After changing a REST route, run `bun run openapi` in `backend`.

## Commit and release

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), because the changelog is made from them. The hooks format and lint what you commit, and run the tests before a push. `bun run release v1.2.3` on `main` runs the checks, sets the version, writes `CHANGELOG.md` and makes the tag. It pushes nothing unless you set `PUSH=1`.

The files listed in `.shared-files` come from [black-garden-ants](https://github.com/Smiduweorc/black-garden-ants). Change them there first, or the "Shared files" check fails.

## Docker images

We do not publish built images yet, so you [build them yourself](docs/operations.md). A dedicated GitHub Action that builds and releases them will be added in the future.

## License

[ISC](LICENSE). [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) has the licences of the packages in the web apps, and `worker/THIRD_PARTY_NOTICES` those in the worker. After changing dependencies, run `bun run notices`.

## Lore

Paper wasps take fibres from dead wood, chew them slowly into a pulp, which they will then press firmly into layers that comes very close to paper. Kinda like conversion.

PaperWasp has a clean git history as the original was inspired by [ConvertX](https://github.com/C4illin/ConvertX/), which while was a cool project caused several issues when we were hosting a few instances during an event.

As a result from run 1 of the event and the noted difficulties, we made an initial revision of it (adding a cache, job limits, microservice style and using postgresql instead), but we still noticed a few oddities when handling larger workloads across different users.

One thing that bugged (HAHA BUGGED) us the most that we had very little control over the roles, user's details and logins (some other stuff like lacking an API as well but yeah). So this project is based on a lesson well learnt and an ideal version of what we would have wanted for the event.

> This project is a little different in that this was the first few times I have open sourced a project where a lot of the UI was done by an LLM. I still think there are a good number of imperfections and I think I will look into re-designing some parts of it by hand.
> I started using a it of mobbin and open-UI for this project against what I would normally do which is to just do it myself without wireframes as I go and this was mostly just one for fun.
>
> Overall I think I got the UI done terrifyingly fast. That said there were numerous times I had to repeatedly document, copy interface shapes, architecture and details as it could not actually seem to understand it directly from the code itself (possibly due to the way I am prompting it or that I am a bit more strict that others. It seems to keep wanting to break away from my tech stack on numerous occasions and also remove lacewing in favour of other jwt libs lol.1)
