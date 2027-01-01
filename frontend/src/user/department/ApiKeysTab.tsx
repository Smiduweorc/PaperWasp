import { useQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { forKeys, NewKeyDialog } from "../../shared/keys/KeyDialogs";
import { KeyRecords } from "../../shared/keys/KeyRecords";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { DepartmentId } from "../../shared/ui/Copy";
import { TextField } from "../../shared/ui/Field";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { Section } from "../../shared/ui/Page";
import { Empty, Loaded } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { Tab } from "./DepartmentPage";

type Service = inferOutput<typeof trpc.serviceAccounts.list>[number];

interface ServiceProps {
	service: Service;
	departmentId: string;
	held: readonly string[];
}

function ServiceSection({ service, departmentId, held }: ServiceProps) {
	const [open, setOpen] = useState<"key" | "disable" | null>(null);
	const { id, name, disabledAt, keys } = service;
	const close = () => setOpen(null);

	return (
		<Section
			title={name}
			action={
				disabledAt ? (
					<p className="muted">
						Disabled <Time at={disabledAt} />
					</p>
				) : (
					<div className="row">
						<Button aria-label={`New key for ${name}`} onClick={() => setOpen("key")}>
							New key
						</Button>
						<Menu label={`More for ${name}`}>
							<MenuItem danger onClick={() => setOpen("disable")}>
								Disable
							</MenuItem>
						</Menu>
					</div>
				)
			}
		>
			{keys.length > 0 ? (
				<KeyRecords keys={keys} mayReplace={!disabledAt} offeredFor={() => forKeys(held)} />
			) : (
				<p className="muted">No keys yet.</p>
			)}
			{open === "key" && (
				<NewKeyDialog
					held={held}
					departmentId={departmentId}
					create={(settings) =>
						client.serviceAccounts.createKey.mutate({
							serviceAccountId: id,
							...settings,
						})
					}
					onClose={close}
				/>
			)}
			{open === "disable" && (
				<ActionDialog
					title={`Disable ${name}?`}
					action="Disable"
					isDangerous
					run={() => client.serviceAccounts.disable.mutate({ serviceAccountId: id })}
					onClose={close}
				>
					<p>All its keys stop working at once. You cannot enable it again.</p>
				</ActionDialog>
			)}
		</Section>
	);
}

function NewService({ departmentId, onClose }: { departmentId: string; onClose: () => void }) {
	const [name, setName] = useState("");

	return (
		<ActionDialog
			title="New service account"
			action="Create"
			run={() => client.serviceAccounts.create.mutate({ departmentId, name: name.trim() })}
			onClose={onClose}
		>
			<TextField
				label="Name"
				hint="The program or device that will use it. Its keys keep working when people leave the department."
				required
				maxLength={100}
				value={name}
				onChange={({ target }) => setName(target.value)}
			/>
		</ActionDialog>
	);
}

function Services({ departmentId }: { departmentId: string }) {
	const me = useMe();
	const [isNew, setNew] = useState(false);
	const services = useQuery(trpc.serviceAccounts.list.queryOptions({ departmentId }));
	const held = me.departments.find(({ id }) => id === departmentId)?.permissions ?? [];

	return (
		<div className="stack">
			<div>
				<Button kind="primary" onClick={() => setNew(true)}>
					New service account
				</Button>
			</div>
			<DepartmentId id={departmentId} />
			<Loaded query={services} what="the service accounts">
				{(rows) =>
					rows.length === 0 ? (
						<Empty isPlain title="No service accounts yet">
							<p>
								A service account holds the API keys of one program, such as a
								scanner.
							</p>
						</Empty>
					) : (
						<div className="stack-wide">
							{rows.map((service) => (
								<ServiceSection
									key={service.id}
									service={service}
									departmentId={departmentId}
									held={held}
								/>
							))}
						</div>
					)
				}
			</Loaded>
			{isNew && <NewService departmentId={departmentId} onClose={() => setNew(false)} />}
		</div>
	);
}

export const ApiKeysTab = () => (
	<Tab needs="department.service_accounts">
		{(departmentId) => <Services departmentId={departmentId} />}
	</Tab>
);
