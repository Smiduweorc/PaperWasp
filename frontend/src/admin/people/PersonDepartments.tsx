import { useState } from "react";
import { client } from "../../shared/api/client";
import { TakeOut } from "../../shared/department/Members";
import { may, mayHere, useDepartmentNames } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { SelectField } from "../../shared/ui/Field";
import { RecordRow, Records } from "../../shared/ui/Records";
import { DepartmentName } from "../names";
import type { Person } from "./rank";

interface Place {
	id: string;
	name: string;
}

function Add({ person, open, onClose }: { person: Person; open: Place[]; onClose: () => void }) {
	const [chosen, setChosen] = useState(open[0]?.id ?? "");
	const name = open.find(({ id }) => id === chosen)?.name;

	return (
		<ActionDialog
			title={`Add ${person.name} to a department`}
			action="Add"
			done={`${person.name} is a member of ${name}.`}
			run={() =>
				client.departments.setMember.mutate({
					departmentId: chosen,
					userId: person.id,
					member: true,
				})
			}
			onClose={onClose}
		>
			<SelectField
				label="Department"
				value={chosen}
				onChange={({ target }) => setChosen(target.value)}
			>
				{open.map(({ id, name }) => (
					<option key={id} value={id}>
						{name}
					</option>
				))}
			</SelectField>
		</ActionDialog>
	);
}

export function PersonDepartments({ person }: { person: Person }) {
	const me = useMe();
	const { list } = useDepartmentNames();
	const [isAdding, setAdding] = useState(false);
	const [leaving, setLeaving] = useState<Place | null>(null);
	const mayManage = (id: string) =>
		may(me, "administrator") ||
		may(me, "department.members") ||
		mayHere(me, "department.members", id);
	const open = list.filter(
		({ id }) => mayManage(id) && !person.departments.some((one) => one.id === id),
	);
	const isMyself = person.id === me.id;

	return (
		<div className="stack">
			{isMyself && <p>Someone else has to add you to a department.</p>}
			{!isMyself && open.length > 0 && (
				<div>
					<Button onClick={() => setAdding(true)}>Add to a department</Button>
				</div>
			)}
			{person.departments.length === 0 ? (
				<p className="muted">Not in a department yet, so they cannot convert files.</p>
			) : (
				<Records label={`Departments of ${person.name}`}>
					{person.departments.map((department) => (
						<RecordRow
							key={department.id}
							title={<DepartmentName id={department.id} />}
							actions={
								mayManage(department.id) && (
									<Button
										aria-label={`Remove from ${department.name}`}
										onClick={() => setLeaving(department)}
									>
										Remove
									</Button>
								)
							}
						/>
					))}
				</Records>
			)}
			{isAdding && <Add person={person} open={open} onClose={() => setAdding(false)} />}
			{leaving && (
				<TakeOut
					departmentId={leaving.id}
					departmentName={leaving.name}
					member={person}
					onClose={() => setLeaving(null)}
				/>
			)}
		</div>
	);
}
