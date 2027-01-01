import { type } from "arktype";
import { PersonName } from "./name";

const Email = type("string.email <= 254");
const Code = type("6 <= string <= 40").describe("a code of 6 to 40 characters");
const Method = type("'email' | 'authenticator'");

export const StartSignInInput = type({ email: Email, method: Method });
export const FinishChallengeInput = type({ challengeId: "string.uuid", code: Code });
export const StartConfirmInput = type({ method: Method });
export const NameInput = type({ name: PersonName });
export const EmailInput = type({ email: Email });
export const CodeInput = type({ code: Code });
export const SessionIdInput = type({ sessionId: "string.uuid" });
