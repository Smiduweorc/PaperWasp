import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { TextField } from "../../shared/ui/Field";
import { Page } from "../../shared/ui/Page";
import { RecordRow, Records, recordLink } from "../../shared/ui/Records";
import { SearchBox } from "../../shared/ui/SearchBox";
import { Split } from "../../shared/ui/Split";
import { Empty, Loaded } from "../../shared/ui/States";
import { Guard } from "../Guard";

/** Below this many, a search is one more thing to look past. */
const SEARCH_FROM = 12;

function NewDepartment({ onClose }: { onClose: () => void }) {
	const [name, setName] = useState("");
	const navigate = useNavigate();

	return (
		<ActionDialog
			title="New department"
			action="Create department"
			run={() => client.departments.create.mutate({ name: name.trim() })}
			onDone={({ id }) => navigate({ to: "/departments/$id", params: { id } })}
			onClose={onClose}
		>
			<TextField
				label="Name"
				required
				maxLength={100}
				value={name}
				onChange={({ target }) => setName(target.value)}
			/>
		</ActionDialog>
	);
}

function List() {
	const departments = useQuery(trpc.departments.list.queryOptions());
	const [search, setSearch] = useState<string>();

	return (
		<Loaded query={departments} what="the departments">
			{(rows) => {
				const found = rows.filter(({ name }) =>
					name.toLowerCase().includes((search ?? "").toLowerCase()),
				);

				return (
					<div className="stack">
						{rows.length >= SEARCH_FROM && (
							<SearchBox
								label="Find a department"
								value={search}
								onSearch={setSearch}
							/>
						)}
						{found.length === 0 ? (
							<Empty
								title={
									search
										? `No department matches "${search}"`
										: "No departments yet"
								}
							/>
						) : (
							<Records label="Departments">
								{found.map(({ id, name }) => (
									<RecordRow
										key={id}
										title={
											<Link
												to="/departments/$id"
												params={{ id }}
												resetScroll={false}
												className={recordLink}
											>
												{name}
											</Link>
										}
									/>
								))}
							</Records>
						)}
					</div>
				);
			}}
		</Loaded>
	);
}

export function DepartmentsPage() {
	const me = useMe();
	const isOpen = useMatchRoute()({ to: "/departments/$id" }) !== false;
	const [isNew, setNew] = useState(false);

	return (
		<Guard place="/departments">
			<Page
				title="Departments"
				action={
					may(me, "departments.manage") && (
						<Button kind="primary" onClick={() => setNew(true)}>
							New department
						</Button>
					)
				}
			>
				<Split list={<List />} detail={isOpen && <Outlet />} />
				{isNew && <NewDepartment onClose={() => setNew(false)} />}
			</Page>
		</Guard>
	);
}
