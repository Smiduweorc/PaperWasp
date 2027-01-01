# Convert files from your own program

You upload a file, start a job, wait for the result and download it. These examples use `curl` and `jq` in bash and run in this order. Every route is described in the OpenAPI document at `/api/v1/openapi.json`, which you can read with your API key.

A department's API key starts with a sign-in: in the web app, open the department, add a service account and make a key with the permission to convert files. The page also shows the department's id, and the key can look it up itself.

```sh
export PAPERWASP=https://app.example.com
export KEY=...

api() { curl --fail-with-body --silent --show-error --header "Authorization: Bearer $KEY" "$@"; }

# Tests the key, and gives the department it belongs to.
DEPARTMENT=$(api "$PAPERWASP/api/v1/account" | jq --raw-output .department.id)
```

Errors look like `{"error":{"code":"BAD_REQUEST","message":"...","requestId":"..."}}`. Give the `requestId` to your administrator if you need help.

## Upload

Say how large the file is. You get links to put its bytes in the storage directly, so no large file passes through the API.

```sh
SIZE=$(stat --format %s photo.png)
api "$PAPERWASP/api/v1/uploads" --json "{\"departmentId\":\"$DEPARTMENT\",\"name\":\"photo.png\",\"size\":$SIZE}" > upload.json

FILE=$(jq --raw-output .id upload.json)
LINK=$(jq --raw-output '.parts[0].url' upload.json)
ETAG=$(curl --fail --silent --show-error --upload-file photo.png --dump-header - --output /dev/null "$LINK" |
	sed --quiet 's/^etag: *"\(.*\)".*/\1/Ip')

api "$PAPERWASP/api/v1/uploads/$FILE/complete" --json "{\"parts\":[{\"number\":1,\"etag\":\"$ETAG\"}]}"
```

A file over 64 MiB has several parts. Send each its own `size` bytes, in order, and list all of them in the last call. The links work for one hour. `GET /api/v1/uploads/{id}/parts` gives new links for the parts that are missing.

## Start a job

`GET /api/v1/formats` lists what can become what, and the options.

```sh
api "$PAPERWASP/api/v1/jobs" --header "Idempotency-Key: invoice-4711" --json \
	"{\"departmentId\":\"$DEPARTMENT\",\"tasks\":[{\"fileId\":\"$FILE\",\"to\":\"jpeg\",\"options\":{\"quality\":80}}]}" > job.json
JOB=$(jq --raw-output .id job.json)
```

Choose the `Idempotency-Key` yourself, one for each job. If you get no answer, send the same request again: you get the first job back and not a second one. The same key with another request gives status 409.

## Wait for the result

Leave a connection open to get each change as it happens. It closes when the job is over:

```sh
api --no-buffer "$PAPERWASP/api/v1/jobs/$JOB/events"
```

If the connection breaks, open it again with the last `id` you saw in the header `Last-Event-ID`. You can also ask for `GET /api/v1/jobs/$JOB` every few seconds, or use a webhook.

## Download

```sh
RESULT=$(api "$PAPERWASP/api/v1/jobs/$JOB/tasks" | jq --raw-output '.[0].resultFileId')
api --location --output photo.jpeg "$PAPERWASP/api/v1/files/$RESULT/content"
```

This answers with a redirect to a link that works for one minute, so ask again for each download. When a task has failed, it has an `errorCode` and no `resultFileId`. `infected` means that the virus scan found something.

## Webhooks

A person adds a webhook in the web app, under the department. An API key cannot do it. The page shows the secret once.

PaperWasp sends a `POST` with JSON to your address, which has to be HTTPS:

```json
{
	"type": "job.completed",
	"timestamp": "2026-12-31T14:24:54.776Z",
	"data": {
		"jobId": "d7ffe7e9-57a9-4b5e-8d35-e6bd4509a3a7",
		"status": "completed",
		"counts": { "total": 1, "completed": 1, "failed": 0, "cancelled": 0 },
		"links": { "job": "/api/v1/jobs/d7ffe7e9-57a9-4b5e-8d35-e6bd4509a3a7" }
	}
}
```

Answer with a 2xx status quickly, and do the work afterwards. After any other answer it is sent again, five times over about 13 hours. The same message can arrive twice, so remember the `webhook-id` of those you have handled.

### Check the signature

Anybody can send a request to your address. Check the signature before you believe one. It follows [Standard Webhooks](https://www.standardwebhooks.com), which has libraries for many languages. In JavaScript:

```js
import { Webhook } from "standardwebhooks";

// Throws if the signature is wrong or the message is over 5 minutes old.
const message = new Webhook(secret).verify(body, headers);
```

`body` must be the bytes as they arrived, not JSON that you parsed and wrote again.

To do it by hand, compute an HMAC with SHA-256 over the id, the time and the body, with dots between them. With the body in `body.json`, the values of the headers `webhook-id` and `webhook-timestamp` in `ID` and `TIME`, and the secret in `SECRET`:

```sh
HEX=$(printf %s "${SECRET#whsec_}" | base64 --decode | od -An -v -tx1 | tr --delete ' \n')
{ printf '%s.%s.' "$ID" "$TIME"; cat body.json; } |
	openssl dgst -sha256 -mac HMAC -macopt "hexkey:$HEX" -binary | base64
```

One of the values in the header `webhook-signature`, which are separated by spaces, must be `v1,` and this result. Then check that `webhook-timestamp` is less than 5 minutes ago.
