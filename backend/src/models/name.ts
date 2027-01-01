import { type } from "arktype";

/** One line of text. The two invisible joiners are part of Persian and Indic spelling. */
export const Name = type("1 <= string <= 100")
	.and(/^(?:[^\p{C}\p{Zl}\p{Zp}]|\u200c|\u200d)*$/u)
	.describe("a name of 1 to 100 characters in one line");

/** Stands in quotes in emails, so it must not end them or bring its own link. */
export const PersonName = Name.and(/^(?!.*:\/\/)[^"]*$/).describe(
	"a name of 1 to 100 characters in one line, without quotes or links",
);
