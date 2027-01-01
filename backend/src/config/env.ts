import { type } from "arktype";

/**
 * Two RFC 1123 labels or more. A single label ("localhost", a container name)
 * cannot work: a Domain attribute has to be a suffix of the request host, and
 * browsers drop a cookie whose Domain is not.
 */
const CookieDomain = type(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/i).describe(
	'a bare parent domain like "example.com": no scheme, no port, no path, at least two labels (leave COOKIE_DOMAIN unset on localhost or where one host serves everything)',
);

/**
 * No "none": a cross-site token cookie is the thing CSRF exploits. The
 * description names the way out, because a frontend on a different registrable
 * domain is what sends people looking for "none" in the first place.
 */
const SameSite = type("'lax' | 'strict'").describe(
	'"lax" or "strict" (a frontend on a different registrable domain has to reach this API through one shared origin, for instance a reverse proxy mounting /trpc under the app\'s domain)',
);

const Key = type("string")
	.narrow((value) => Buffer.from(value, "base64").length === 32)
	.describe("32 random bytes in base64 (openssl rand -base64 32)");

const Env = type({
	NODE_ENV: "'development' | 'test' | 'production'",
	PORT: "1 <= number <= 65535",
	// What this copy serves: the user app, the admin panel, or both (development only).
	SURFACE: "'user' | 'admin' | 'all'",
	// The built web app. Unset, this process serves the API alone.
	"WEB_ROOT?": "string > 0",
	LOG_LEVEL: "'debug' | 'info' | 'warn' | 'error' | 'silent'",
	// Tags every log line, so one stream can carry more than one service.
	SERVICE_NAME: "string > 0",
	DATABASE_URL: "string > 0",
	CORS_ORIGIN: "string > 0",

	// 32 characters is only the first gate. lacewing entropy-checks the secret
	// when it imports the key: a human-chosen passphrase - even a long one -
	// throws ENTROPY_CHECK_FAILED and the app refuses to boot. Generate one with
	//   openssl rand -base64 48
	"JWT_SECRET?": "string >= 32",
	// lacewing refuses to sign access tokens that live longer than an hour.
	ACCESS_TOKEN_MINUTES: "1 <= number.integer <= 60",
	SESSION_HOURS: "1 <= number.integer <= 24",
	// 32 random bytes in base64. Codes are hashed and authenticator secrets encrypted with
	// keys derived from it, so losing it means every authenticator has to be set up again.
	"SECRET_KEY?": Key,
	SMTP_URL: "string.url",
	AMQP_URL: "string.url",
	S3_ENDPOINT: "string.url",
	// The address browsers and API clients reach. A name of its own, so that a file can
	// never run script in the web app.
	S3_PUBLIC_ENDPOINT: "string.url",
	S3_WORKER_ENDPOINT: "string.url",
	S3_REGION: "string > 0",
	S3_BUCKET: "string > 0",
	S3_ACCESS_KEY: "string > 0",
	S3_SECRET_KEY: "string > 0",
	// The audit archive: a bucket with Object Lock, best in an account of its own. The
	// sealer needs all of these. The Admin API needs all but the signing key, and answers
	// "not set up" to a verification without them.
	"AUDIT_S3_ENDPOINT?": "string.url",
	AUDIT_S3_REGION: "string > 0",
	"AUDIT_S3_ACCESS_KEY?": "string > 0",
	"AUDIT_S3_SECRET_KEY?": "string > 0",
	"AUDIT_BUCKET?": "string > 0",
	AUDIT_KEEP_DAYS: "1 <= number.integer <= 36500",
	// Ed25519, PKCS8, as PEM or in base64. Give it to the sealer only.
	"AUDIT_SIGNING_KEY?": "string > 0",
	// In base64. More than one after a change of key, so that older seals can be checked.
	AUDIT_PUBLIC_KEYS: "string[]",
	GATEWAY_PORT: "1 <= number <= 65535",
	METRICS_PORT: "1 <= number <= 65535",
	// Tasks sent to one queue ahead of time. About twice the workers' slots.
	QUEUE_WINDOW: "1 <= number.integer <= 10000",
	// How many proxies in front add to X-Forwarded-For. 0 ignores the header.
	TRUSTED_PROXY_HOPS: "0 <= number.integer <= 5",
	/** This process's own address. The other two are for links in emails. */
	WEB_URL: "string.url",
	APP_URL: "string.url",
	ADMIN_URL: "string.url",
	// The Notifier's only way out (deploy/smokescreen). It refuses to start in production
	// without one.
	"EGRESS_PROXY_URL?": /^http:\/\/[^\s/]+\/?$/,
	// Host names that webhooks may reach although they are private. Only without a proxy,
	// which has its own list.
	WEBHOOK_ALLOWED_HOSTS: "string[]",
	MAIL_FROM: "string > 0",
	// `iss`/`aud` are pinned at verification; a token minted for another
	// deployment fails here regardless of its signature.
	JWT_ISSUER: "string > 0",
	JWT_AUDIENCE: "string > 0",

	// No COOKIE_SECURE switch: every cookie this app sets is Secure,
	// unconditionally (lacewing will not emit anything weaker, and the CSRF
	// cookie matches it). http://localhost counts as a secure context, so dev
	// works; anything non-local must be https. "none" is likewise not an
	// option - cross-site token cookies are how CSRF happens.
	COOKIE_SAME_SITE: SameSite,
	// Unset leaves the cookies host-only: only the host that set them gets them
	// back, which is what localhost and one hostname serving both halves want.
	// Split the app and the API across app.example.com and api.example.com and
	// the CSRF cookie breaks first - http/cookies.ts leaves it readable by
	// script so the page can echo it back as a header, and script on the app
	// host cannot read a cookie the API host scoped to itself, so the header is
	// never sent and every mutation comes back a CSRF failure.
	// COOKIE_DOMAIN=example.com scopes all three cookies to the shared parent,
	// at the price of reaching every subdomain under it - and the CSRF cookie
	// is the one a neighbouring subdomain can read as well.
	"COOKIE_DOMAIN?": CookieDomain,
});

const cookieDomain = (process.env.COOKIE_DOMAIN ?? "").trim().replace(/^\./, "");

/** A default for development. In production the variable has to be set, or the app stops. */
const devDefault = (name: string, value: string): string =>
	process.env[name] ?? (process.env.NODE_ENV === "production" ? "" : value);

const webUrl = devDefault("WEB_URL", "http://localhost:5173");

/** An optional variable. Empty, as in .env.example, counts as not set. */
const given = (name: string) => (process.env[name] ? { [name]: process.env[name] } : {});

// Defaults are applied before validation so the schema stays a plain shape check -
// no morphs, no surprises about whether a default is validated as input or output.
const result = Env({
	...given("AUDIT_S3_ENDPOINT"),
	AUDIT_S3_REGION: process.env.AUDIT_S3_REGION || "us-east-1",
	...given("AUDIT_S3_ACCESS_KEY"),
	...given("AUDIT_S3_SECRET_KEY"),
	...given("AUDIT_BUCKET"),
	AUDIT_KEEP_DAYS: Number(process.env.AUDIT_KEEP_DAYS || 365),
	...given("AUDIT_SIGNING_KEY"),
	AUDIT_PUBLIC_KEYS: (process.env.AUDIT_PUBLIC_KEYS ?? "").split(",").filter(Boolean),
	NODE_ENV: process.env.NODE_ENV ?? "development",
	PORT: Number(process.env.PORT ?? 3000),
	SURFACE: process.env.SURFACE ?? (process.env.NODE_ENV === "production" ? "user" : "all"),
	...given("WEB_ROOT"),
	LOG_LEVEL: process.env.LOG_LEVEL ?? "info",
	SERVICE_NAME: process.env.SERVICE_NAME ?? "paperwasp-api",
	DATABASE_URL: process.env.DATABASE_URL ?? "",
	CORS_ORIGIN: devDefault("CORS_ORIGIN", "http://localhost:5173"),
	...given("JWT_SECRET"),
	ACCESS_TOKEN_MINUTES: Number(process.env.ACCESS_TOKEN_MINUTES ?? 15),
	SESSION_HOURS: Number(process.env.SESSION_HOURS ?? 8),
	...given("SECRET_KEY"),
	AMQP_URL: devDefault("AMQP_URL", "amqp://paperwasp:paperwasp@localhost:5682"),
	S3_ENDPOINT: devDefault("S3_ENDPOINT", "http://localhost:8343"),
	S3_PUBLIC_ENDPOINT:
		process.env.S3_PUBLIC_ENDPOINT ?? devDefault("S3_ENDPOINT", "http://localhost:8343"),
	S3_WORKER_ENDPOINT:
		process.env.S3_WORKER_ENDPOINT ?? devDefault("S3_ENDPOINT", "http://localhost:8343"),
	S3_REGION: process.env.S3_REGION ?? "us-east-1",
	S3_BUCKET: process.env.S3_BUCKET ?? "paperwasp-files",
	S3_ACCESS_KEY: devDefault("S3_ACCESS_KEY", "paperwasp"),
	S3_SECRET_KEY: devDefault("S3_SECRET_KEY", "paperwasp-dev-secret"),
	GATEWAY_PORT: Number(process.env.GATEWAY_PORT ?? 3100),
	METRICS_PORT: Number(process.env.METRICS_PORT ?? 9464),
	QUEUE_WINDOW: Number(process.env.QUEUE_WINDOW ?? 50),
	TRUSTED_PROXY_HOPS: Number(process.env.TRUSTED_PROXY_HOPS ?? 0),
	WEB_URL: webUrl,
	APP_URL: process.env.APP_URL || webUrl,
	ADMIN_URL: process.env.ADMIN_URL || webUrl,
	...(process.env.EGRESS_PROXY_URL ? { EGRESS_PROXY_URL: process.env.EGRESS_PROXY_URL } : {}),
	WEBHOOK_ALLOWED_HOSTS: (process.env.WEBHOOK_ALLOWED_HOSTS ?? "")
		.toLowerCase()
		.split(",")
		.map((host) => host.trim())
		.filter(Boolean),
	SMTP_URL: devDefault("SMTP_URL", "smtp://localhost:1025"),
	MAIL_FROM: devDefault("MAIL_FROM", "PaperWasp <paperwasp@localhost>"),
	JWT_ISSUER: devDefault("JWT_ISSUER", "http://localhost:3000"),
	JWT_AUDIENCE: devDefault("JWT_AUDIENCE", "http://localhost:3000/trpc"),
	COOKIE_SAME_SITE: process.env.COOKIE_SAME_SITE ?? "lax",
	// Absent rather than "", because absent is what leaves the cookies
	// host-only. RFC 6265 reads ".example.com" and "example.com" alike, so the
	// dot is stripped above and the pattern has one shape to accept.
	...(cookieDomain ? { COOKIE_DOMAIN: cookieDomain } : {}),
});

if (result instanceof type.errors) {
	throw new Error(
		`Invalid environment:\n${result.summary}\n\nDid you copy .env.example to .env?`,
	);
}

export const env = result;
export type Env = typeof env;

/**
 * For secrets that only some processes get. The worker gateway and the Dispatcher run
 * without them, so that a break-in there does not give away sign-ins.
 */
export function requireEnv(name: "JWT_SECRET" | "SECRET_KEY"): string {
	const value = env[name];

	if (!value) throw new Error(`This process needs ${name}`);

	return value;
}
