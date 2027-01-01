import { AppError } from "../lib/errors";

const DISCORD_PATH = /^\/api\/webhooks\/\d{1,20}\/[\w-]{1,200}$/;

/** Checks an address a person typed. The errors never repeat it: it may hold a token. */
export function parseEndpointUrl(kind: "webhook" | "discord", typed: string): URL {
	const url = URL.parse(typed);

	if (url?.protocol !== "https:") {
		throw new AppError("BAD_REQUEST", "The address has to start with https://.");
	}

	if (url.username || url.password || url.hash) {
		throw new AppError(
			"BAD_REQUEST",
			"The address cannot contain a user name, a password or a part after #.",
		);
	}

	if (
		kind === "discord" &&
		!(url.host === "discord.com" && DISCORD_PATH.test(url.pathname) && url.search === "")
	) {
		throw new AppError(
			"BAD_REQUEST",
			"A Discord address looks like https://discord.com/api/webhooks/<number>/<token>.",
		);
	}

	return url;
}
