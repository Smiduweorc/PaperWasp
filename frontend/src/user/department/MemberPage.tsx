import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Section } from "../../shared/ui/Page";
import { Detail } from "../../shared/ui/Split";
import { useDepartment } from "../department";
import { FileRecords } from "../history/FileRecords";

export function MemberPage() {
	const { id } = useParams({ from: "/app/department/members/$id" });
	const me = useMe();
	const departmentId = useDepartment() ?? "";
	const members = useQuery(trpc.departments.members.queryOptions({ departmentId }));
	const member = members.data?.find((one) => one.id === id);

	return (
		<Detail
			key={id}
			title={member?.name ?? (members.data ? "Not a member" : "Member")}
			back={
				<Link
					to="/department/members"
					search={(old) => ({ ...old, after: undefined })}
					resetScroll={false}
				>
					All members
				</Link>
			}
		>
			{members.data && !member && <p>This person is not a member of this department.</p>}
			{member && <p>{member.email}</p>}
			{member && mayHere(me, "department.overrides", departmentId) && (
				<p>
					<Link
						to="/department/permissions"
						search={({ department }) => ({ department, for: id })}
					>
						Permissions in this department
					</Link>
				</p>
			)}
			{member && (mayHere(me, "files.view_department", departmentId) || id === me.id) && (
				<Section title="Stored files">
					<FileRecords
						departmentId={departmentId}
						ownerId={id}
						mayDelete={id === me.id || mayHere(me, "files.delete_others", departmentId)}
					/>
				</Section>
			)}
		</Detail>
	);
}
