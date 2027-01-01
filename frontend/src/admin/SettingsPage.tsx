import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../shared/api/client";
import { SettingsForm } from "../shared/department/SettingsForm";
import {
	describeSetting,
	FIELDS,
	type SettingKey,
	type Settings,
} from "../shared/department/settingFields";
import { formatMoment } from "../shared/format";
import { ActionDialog } from "../shared/ui/ActionDialog";
import { Button } from "../shared/ui/Button";
import { pageLimit, pageSize, usePager } from "../shared/ui/listSearch";
import { Page } from "../shared/ui/Page";
import { PagedRecords } from "../shared/ui/PagedRecords";
import { RecordRow } from "../shared/ui/Records";
import { Empty } from "../shared/ui/States";
import { Time } from "../shared/ui/Time";
import { isPending } from "../shared/useAction";
import { Guard } from "./Guard";
import { PersonName, useNames } from "./names";

type Version = inferOutput<typeof trpc.settings.versions>[number];

export const SettingsPage = () => (
	<Guard place="/settings">
		<Page title="Settings" action={<Link to="/settings/history">Earlier settings</Link>}>
			<SettingsForm />
		</Page>
	</Guard>
);

const describe = (values: Version["values"]) =>
	(Object.entries(values) as [SettingKey, Settings[SettingKey]][])
		.filter(([key]) => key in FIELDS)
		.map(([key, value]) => `${FIELDS[key].name}: ${describeSetting(key, value)}`);

function Restore({ version, onClose }: { version: Version; onClose: () => void }) {
	return (
		<ActionDialog
			title={`Use the settings from ${formatMoment(version.createdAt)}?`}
			action="Use these settings"
			asksReason
			run={(reason) => client.settings.restore.mutate({ versionId: version.id, reason })}
			done={(result) =>
				isPending(result)
					? "Sent for approval. You can find it under Approvals."
					: "The earlier settings are in use again."
			}
			onClose={onClose}
		>
			<ul>
				{describe(version.values).map((line) => (
					<li key={line}>{line}</li>
				))}
			</ul>
			<p>Files that are older than these storage times will be deleted.</p>
		</ActionDialog>
	);
}

function Versions() {
	const { after } = useSearch({ from: "/app/settings/history" });
	const [restoring, setRestoring] = useState<Version | null>(null);
	const versions = useQuery(
		trpc.settings.versions.queryOptions({
			limit: pageLimit(pageSize()),
			...(after && { cursor: after }),
		}),
	);
	const pages = usePager(versions.data ?? [], after);
	const nameOf = useNames(pages.shown.map(({ changedById }) => changedById));

	return (
		<Page title="Earlier settings">
			<p>
				<Link to="/settings">Back to the current settings</Link>
			</p>
			<PagedRecords
				isPlain
				query={versions}
				pages={pages}
				what="the earlier settings"
				rows="settings"
				label="Settings, newest first"
				empty={<Empty isPlain title="The settings have not been changed yet" />}
			>
				{(version, index) => (
					<RecordRow
						key={version.id}
						title={version.reason}
						detail={describe(version.values).join(". ") || "Default settings"}
						facts={
							<>
								<Time at={version.createdAt} />
								{version.changedById && (
									<PersonName
										id={version.changedById}
										name={nameOf(version.changedById)}
									/>
								)}
							</>
						}
						actions={
							index === 0 && !after ? (
								<span className="strong small">Current</span>
							) : (
								<Button
									aria-label={`Use again: ${version.reason}`}
									onClick={() => setRestoring(version)}
								>
									Use again
								</Button>
							)
						}
					/>
				)}
			</PagedRecords>
			{restoring && <Restore version={restoring} onClose={() => setRestoring(null)} />}
		</Page>
	);
}

export const SettingsHistoryPage = () => (
	<Guard place="/settings">
		<Versions />
	</Guard>
);
