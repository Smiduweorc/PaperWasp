import { type } from "arktype";

/**
 * Two RFC 1123 labels or more. Browsers drop a cookie whose Domain is a single label, such as
 * "localhost".
 */
const CookieDomain = type(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/i).describe(
	'a bare parent domain like "example.com": no scheme, no port, no path, at least two labels (leave COOKIE_DOMAIN unset on localhost or where one host serves everything)',
);

/** No "none", which would send the token cookies with requests from other sites. */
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

	// lacewing also checks the entropy, so a passphrase stops the start, even a long one. Make one
	// with: openssl rand -base64 48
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
	// The address browsers and API clients reach. Use another host than the web app, so that a file
	// can never run script in it.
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
	// Checked in every token, so one from another deployment is refused.
	JWT_ISSUER: "string > 0",
	JWT_AUDIENCE: "string > 0",

	// Every cookie is Secure. Browsers accept that on http://localhost; any other host needs https.
	COOKIE_SAME_SITE: SameSite,
	// Unset, only the host that set the cookies gets them back. When the app and the API have
	// different hosts, set the domain they share, such as example.com. Without it the page cannot
	// read the CSRF cookie, and every mutation fails. All subdomains then get the cookies and can
	// read the CSRF one.
	"COOKIE_DOMAIN?": CookieDomain,
});

const cookieDomain = (process.env.COOKIE_DOMAIN ?? "").trim().replace(/^\./, "");

/** A default for development. In production the variable has to be set, or the app stops. */
const devDefault = (name: string, value: string): string =>
	process.env[name] ?? (process.env.NODE_ENV === "production" ? "" : value);

const webUrl = devDefault("WEB_URL", "http://localhost:5173");

/** An optional variable. Empty, as in .env.example, counts as not set. */
const given = (name: string) => (process.env[name] ? { [name]: process.env[name] } : {});

// Defaults are filled in before validation, so the schema only checks.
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
	// Left out when empty, which keeps the cookies host-only. RFC 6265 ignores the leading dot,
	// which is removed above.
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
 * For secrets that only some processes get. The worker gateway and the Dispatcher run without them.
 */
export function requireEnv(name: "JWT_SECRET" | "SECRET_KEY"): string {
	const value = env[name];

	if (!value) throw new Error(`This process needs ${name}`);

	return value;
}
