import { useMutation, useQueryClient } from "@tanstack/react-query";
import { notify } from "./ui/notices";

interface Options<Result> {
	/** Said when it worked and the page alone does not show it. */
	done?: string | ((result: Result) => string | undefined);
	onDone?: (result: Result) => unknown;
}

/**
 * Something a person does. Everything on the page is asked for again afterwards: a change
 * to a role or a limit shows up in more places than the caller could list.
 */
export function useAction<Input, Result>(
	run: (input: Input) => Promise<Result>,
	{ done, onDone }: Options<Result> = {},
) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn: (input: Input) => run(input),
		onSuccess: (result) => {
			void queryClient.invalidateQueries();
			const text = typeof done === "function" ? done(result) : done;
			if (text) notify(text);
			onDone?.(result);
		},
	});
}

/** The change was stored for a second person instead of made. */
export function isPending(result: unknown): result is { approvalId: string } {
	return typeof result === "object" && result !== null && "approvalId" in result;
}
