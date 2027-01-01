interface Explanation {
	what: string;
	/** What the person who sent the file can do. */
	todo: string;
}

const EXPLANATIONS: Record<string, Explanation> = {
	converter_failed: {
		what: "This file could not be converted",
		todo: "Check that it opens on your computer, or choose another format.",
	},
	timeout: {
		what: "The conversion took too long",
		todo: "Split the file into smaller ones, or choose a smaller size.",
	},
	out_of_memory: {
		what: "The file is too large to convert",
		todo: "Split it into smaller ones, or choose a smaller size.",
	},
	output_too_large: {
		what: "The result would have been too large",
		todo: "Choose a lower quality or a smaller size.",
	},
	storage_failed: {
		what: "The file could not be saved because of a problem on our side",
		todo: "Convert it again.",
	},
	scan_failed: {
		what: "The virus scan did not finish because of a problem on our side",
		todo: "Convert it again.",
	},
	invalid_input: {
		what: "The file is damaged or has the wrong ending",
		todo: "Save it again in the program it comes from and upload the new copy.",
	},
	infected: {
		what: "The virus scan found something in this file",
		todo: "Do not open it. Tell your IT department where it came from.",
	},
	encrypted_input: {
		what: "The file has a password",
		todo: "Save a copy without the password and upload that one.",
	},
};

export const explainError = (code: string | null): Explanation =>
	EXPLANATIONS[code ?? ""] ?? {
		what: "This file could not be converted",
		todo: "Upload it and try again.",
	};
