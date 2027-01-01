import { useState } from "react";
import { client } from "../../shared/api/client";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog, REASON_MIN } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { TextField } from "../../shared/ui/Field";
import type { Job } from "./words";

export function StopConversion({ job }: { job: Job }) {
	const me = useMe();
	const [isAsking, setAsking] = useState(false);
	const [reason, setReason] = useState("");
	const isMine = job.createdById === me.id;
	const mayStop = isMine || mayHere(me, "files.cancel_others", job.departmentId);

	if (job.status !== "active" || !mayStop) return null;

	return (
		<>
			<Button onClick={() => setAsking(true)}>Stop</Button>
			{isAsking && (
				<ActionDialog
					title="Stop this conversion?"
					action="Stop conversion"
					isDangerous
					run={() =>
						client.jobs.cancel.mutate({
							id: job.id,
							...(reason.trim() && { reason: reason.trim() }),
						})
					}
					onClose={() => setAsking(false)}
				>
					<p>
						Files that are already converted are kept. The others will not be converted.
					</p>
					{!isMine && (
						<TextField
							label="Reason (optional)"
							hint="Shown to whoever started the conversion."
							minLength={REASON_MIN}
							maxLength={500}
							value={reason}
							onChange={({ target }) => setReason(target.value)}
						/>
					)}
				</ActionDialog>
			)}
		</>
	);
}
