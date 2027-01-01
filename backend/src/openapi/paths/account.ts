import { type } from "arktype";
import { describeOperations } from "../registry";
import { AccountView, KeyView } from "../schemas";

export const accountDocs = describeOperations({
	getAccount: {
		summary: "The caller, with what they may do. Also the way to test an API key.",
		tags: ["Account"],
		responses: {
			200: {
				description: "The signed-in person, or the API key with its department.",
				schema: AccountView.or(KeyView),
			},
			401: "Signed out, or the key is wrong, revoked, expired or used from elsewhere.",
			503: "The database cannot be reached, so the token cannot be checked.",
		},
	},
	getDescription: {
		summary: "This document, for client generators and API tools.",
		tags: ["Account"],
		responses: {
			200: { description: "OpenAPI 3.1.", schema: type({ openapi: "string" }) },
			401: "Signed out, or the key is not valid.",
		},
	},
});
