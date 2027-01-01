import { createContext, type ReactNode, useContext, useState } from "react";
import { Notice } from "./ui/States";
import { isPending } from "./useAction";

/** A change that was sent for approval. `input` is what the server would do. */
export interface WaitingRequest {
	id: string;
	action: string;
	input: Record<string, unknown>;
}

interface Requests {
	/** The caller's own requests that nobody has decided yet. */
	list: readonly WaitingRequest[];
	updatedAt: number;
	linkTo: (id: string) => ReactNode;
}

/** Filled by the admin panel. The user app has no page for requests. */
const RequestsContext = createContext<Requests | null>(null);
export const WaitingRequests = RequestsContext.Provider;

/** What already waits for approval here, so that nobody sends the same change twice. */
export function useWaiting(
	action: string,
	concerns: (input: Record<string, unknown>) => boolean,
): [readonly WaitingRequest[], (result: unknown, input: Record<string, unknown>) => void] {
	const known = useContext(RequestsContext);
	const [sent, setSent] = useState<(WaitingRequest & { at: number }) | null>(null);
	const waiting = (known?.list ?? []).filter(
		(one) => one.action === action && concerns(one.input),
	);
	// Until the list has been asked for again, the answer to the change is all there is.
	const isNews = sent !== null && (!known || sent.at > known.updatedAt);
	const remember = (result: unknown, input: Record<string, unknown>) => {
		if (isPending(result)) setSent({ id: result.approvalId, action, input, at: Date.now() });
	};

	return [isNews ? [...waiting.filter(({ id }) => id !== sent.id), sent] : waiting, remember];
}

export function WaitingNotice({ requests }: { requests: readonly WaitingRequest[] }) {
	const known = useContext(RequestsContext);

	return requests.map(({ id }) => (
		<Notice key={id} tone="care">
			<p className="strong">Waiting for approval</p>
			<p>
				You asked for a change here. A second person has to approve it first.{" "}
				{known?.linkTo(id)}
			</p>
		</Notice>
	));
}
