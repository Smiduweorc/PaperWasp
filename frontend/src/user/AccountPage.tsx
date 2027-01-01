import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { client, trpc } from "../shared/api/client";
import { forKeys, type KeySettings, NewKeyDialog } from "../shared/keys/KeyDialogs";
import { KeyRecords } from "../shared/keys/KeyRecords";
import { Account } from "../shared/session/Account";
import { may, useDepartmentNames } from "../shared/session/departments";
import { signOut } from "../shared/session/ending";
import { type Me, useMe } from "../shared/session/session";
import { Button } from "../shared/ui/Button";
import { DepartmentId } from "../shared/ui/Copy";
import { SelectField } from "../shared/ui/Field";
import { Section } from "../shared/ui/Page";
import { Loaded } from "../shared/ui/States";
import { useDepartment } from "./department";

const heldIn = (me: Me, id: string | undefined) =>
	me.departments.find((department) => department.id === id)?.permissions ?? [];

function KeyList({ mayReplace }: { mayReplace: boolean }) {
	const me = useMe();
	const { nameOf } = useDepartmentNames();
	const keys = useQuery(trpc.apiKeys.list.queryOptions());

	return (
		<Loaded query={keys} what="your keys">
			{(rows) =>
				rows.length === 0 ? (
					<p className="muted">
						No API keys yet. A program can use a key to convert files with your account.
					</p>
				) : (
					<KeyRecords
						keys={rows}
						mayReplace={mayReplace}
						offeredFor={({ departmentId }) => forKeys(heldIn(me, departmentId))}
						{...(me.departments.length > 1 && {
							placeOf: ({ departmentId }) => nameOf(departmentId),
						})}
					/>
				)
			}
		</Loaded>
	);
}

function OwnKeys() {
	const me = useMe();
	const { nameOf } = useDepartmentNames();
	const current = useDepartment();
	const [chosen, setChosen] = useState(current);
	const [isNew, setNew] = useState(false);
	const keys = useQuery(trpc.apiKeys.list.queryOptions());
	const isAllowed = may(me, "account.api_keys");
	const isPossible = isAllowed && !me.apiKeysBlocked && chosen !== undefined;

	// Whoever may not make keys and has none does not need to know about them.
	if (!isAllowed && !keys.data?.length) return null;

	const create = (settings: KeySettings & { days: number }) =>
		client.apiKeys.create.mutate({ departmentId: chosen ?? "", ...settings });

	return (
		<Section
			title="API keys"
			action={
				<Button disabled={!isPossible} onClick={() => setNew(true)}>
					New key
				</Button>
			}
		>
			{me.apiKeysBlocked ? (
				<p>An administrator has blocked you from creating or replacing API keys.</p>
			) : (
				!isAllowed && <p>You no longer have permission to create or replace API keys.</p>
			)}
			{isPossible && me.departments.length > 1 && (
				<SelectField
					label="Department for new keys"
					value={chosen}
					onChange={({ target }) => setChosen(target.value)}
				>
					{me.departments.map(({ id }) => (
						<option key={id} value={id}>
							{nameOf(id) ?? "Loading..."}
						</option>
					))}
				</SelectField>
			)}
			{chosen && isPossible && <DepartmentId id={chosen} name={nameOf(chosen)} />}
			<KeyList mayReplace={isPossible} />
			<p>
				<a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
					API description (OpenAPI, opens in a new tab)
				</a>
			</p>
			{isNew && (
				<NewKeyDialog
					held={heldIn(me, chosen)}
					departmentId={chosen ?? ""}
					create={create}
					onClose={() => setNew(false)}
				/>
			)}
		</Section>
	);
}

export const AccountPage = () => (
	<Account onSignOut={signOut}>
		<OwnKeys />
	</Account>
);
