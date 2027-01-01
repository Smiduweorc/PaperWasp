import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { trpc } from "../api/client";
import { Button } from "../ui/Button";
import { RecordRow, Records } from "../ui/Records";
import { SearchBox } from "../ui/SearchBox";
import { Loaded } from "../ui/States";

export interface FoundPerson {
	id: string;
	name: string;
	email?: string;
}

const LETTERS_MIN = 2;

interface Props {
	departmentId: string;
	onChoose: (person: FoundPerson) => void;
	action?: string;
	/** Said instead of the button, for people who need not be chosen. */
	already?: (id: string) => ReactNode;
	/** What to do about somebody without an account. The default is to ask an administrator. */
	whenNobody?: ((search: string) => ReactNode) | undefined;
}

/** Finds anybody in the organisation, for people who may add members. */
export function FindPerson({
	departmentId,
	onChoose,
	action = "Choose",
	already,
	whenNobody,
}: Props) {
	const [search, setSearch] = useState<string>();
	const isLong = (search?.length ?? 0) >= LETTERS_MIN;
	const people = useQuery(
		trpc.departments.findPeople.queryOptions(
			{ departmentId, search: search ?? "" },
			{ enabled: isLong, placeholderData: keepPreviousData },
		),
	);

	return (
		<div className="stack-tight">
			<SearchBox label="Name or email" value={search} onSearch={setSearch} />
			{isLong && (
				<Loaded query={people} what="people">
					{(rows) =>
						rows.length === 0 ? (
							<div role="status" className="stack-tight">
								<p>No one found. They may not have an account yet.</p>
								{whenNobody?.(search ?? "") ?? (
									<p>Ask an administrator to invite them.</p>
								)}
							</div>
						) : (
							<Records label="People found">
								{rows.map((person) => (
									<RecordRow
										key={person.id}
										title={person.name}
										detail={person.email}
										actions={
											already?.(person.id) || (
												<Button
													aria-label={`${action} ${person.name}`}
													onClick={() => onChoose(person)}
												>
													{action}
												</Button>
											)
										}
									/>
								))}
							</Records>
						)
					}
				</Loaded>
			)}
		</div>
	);
}
