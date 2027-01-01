import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { needsConfirmation } from "../../shared/api/errors";
import { count, formatNumber } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog, DialogActions } from "../../shared/ui/Dialog";
import { TextField } from "../../shared/ui/Field";
import { Loaded, Notice, Problem } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { saveFile } from "../../shared/usage/csv";
import { useAction } from "../../shared/useAction";
import type { AuditSearch } from "../router";
import { auditFilter, LOOK_ONCE } from "./auditQuery";

/** The most the server checks at once. */
const CHECKED_MAX = 1000;

export function ExportDialog({ search, onClose }: { search: AuditSearch; onClose: () => void }) {
	const [from, setFrom] = useState(search.from ?? "");
	const [to, setTo] = useState(search.to ?? "");
	const run = async () => {
		const filter = auditFilter({ ...search, from, to });
		if (!filter.from || !filter.to || from > to)
			throw new Error("The first day has to be before the last day.");
		const lines: string[] = [];
		const answer = await client.audit.export.query({
			...filter,
			from: filter.from,
			to: filter.to,
		});
		for await (const part of answer) lines.push(part);
		saveFile(`paperwasp-audit-${from}-${to}.jsonl`, lines.join(""), "application/jsonl");
	};
	const save = useAction(run, { done: "Export saved.", onDone: onClose });

	return (
		<Dialog title="Export the audit trail" onClose={onClose}>
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault();
					save.mutate(undefined);
				}}
			>
				<p>
					At most 31 days, one event per line (JSON Lines). The filters on the page apply,
					and the export itself is recorded.
				</p>
				<TextField
					label="First day"
					type="date"
					required
					value={from}
					onChange={({ target }) => setFrom(target.value)}
				/>
				<TextField
					label="Last day"
					type="date"
					required
					value={to}
					onChange={({ target }) => setTo(target.value)}
				/>
				<Problem error={save.error} />
				<DialogActions>
					<Button kind="primary" type="submit" busy={save.isPending}>
						Export
					</Button>
					<Button onClick={onClose}>Cancel</Button>
				</DialogActions>
			</form>
		</Dialog>
	);
}

/** Whether somebody could have changed the trail unnoticed. */
export function SealState() {
	const state = useQuery(trpc.audit.state.queryOptions(undefined, LOOK_ONCE));
	const last = state.data?.lastSeal?.number ?? 0;
	const check = useAction((to: number) =>
		client.audit.verify.mutate({ from: Math.max(1, to - CHECKED_MAX + 1), to }),
	);

	// The list below asks for the codes; once is enough.
	if (needsConfirmation(state.error)) return null;

	return (
		<Loaded query={state} what="the seals">
			{({ lastSeal, unsealedEvents, configured }) => (
				<div className="stack-tight">
					<div className="row">
						<p className="small">
							{lastSeal ? (
								<>
									Sealed against changes up to <Time at={lastSeal.createdAt} />.{" "}
									{count(unsealedEvents, "newer event")} not sealed yet.
								</>
							) : (
								"No events have been sealed yet."
							)}
							{!configured && " The sealed archive is not set up on this server."}
						</p>
						{lastSeal && configured && (
							<Button busy={check.isPending} onClick={() => check.mutate(last)}>
								Check seals
							</Button>
						)}
					</div>
					{check.data && (
						<Notice tone={check.data.ok ? "good" : "bad"}>
							<p role="status">
								{check.data.ok
									? `${count(check.data.checked, "seal")} checked${last > CHECKED_MAX ? ", the newest ones" : ""}. No event was altered.`
									: `Seal ${formatNumber(check.data.number)} does not match: ${check.data.problem}`}
							</p>
						</Notice>
					)}
					<Problem error={check.error} />
				</div>
			)}
		</Loaded>
	);
}
