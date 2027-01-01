import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { useSetSearch } from "../../shared/ui/listSearch";
import { RecordRow, Records } from "../../shared/ui/Records";
import { SearchBox } from "../../shared/ui/SearchBox";
import { Loaded } from "../../shared/ui/States";
import { useNames } from "../names";
import styles from "./WhoFilter.module.css";

const FOUND_MAX = 8;

function Choose({ onChoose, onClose }: { onChoose: (id: string) => void; onClose: () => void }) {
	const [search, setSearch] = useState<string>();
	const people = useQuery(
		trpc.people.list.queryOptions(
			{ limit: FOUND_MAX, ...(search && { search }) },
			{ placeholderData: keepPreviousData },
		),
	);

	return (
		<Dialog title="Show what one person did" onClose={onClose}>
			<SearchBox label="Name or email" value={search} onSearch={setSearch} />
			<Loaded query={people} what="people">
				{(rows) =>
					rows.length === 0 ? (
						<p role="status">No one found.</p>
					) : (
						<Records label="People found">
							{rows.map(({ id, name, email }) => (
								<RecordRow
									key={id}
									title={name}
									detail={email}
									actions={
										<Button
											aria-label={`Choose ${name}`}
											onClick={() => onChoose(id)}
										>
											Choose
										</Button>
									}
								/>
							))}
						</Records>
					)
				}
			</Loaded>
		</Dialog>
	);
}

/** Who did it. Anybody who may not look up people can still clear a filter from a link. */
export function WhoFilter({ actor }: { actor: string | undefined }) {
	const me = useMe();
	const nameOf = useNames([actor]);
	const setSearch = useSetSearch();
	const [isChoosing, setChoosing] = useState(false);
	const mayChoose = may(me, "people.view");

	if (!mayChoose && !actor) return null;

	return (
		<fieldset className={styles.who}>
			<legend>Who</legend>
			<div className="row">
				{mayChoose && (
					<Button onClick={() => setChoosing(true)}>
						{actor ? nameOf(actor) : "Anyone"}
					</Button>
				)}
				{!mayChoose && actor && <strong>{nameOf(actor)}</strong>}
				{actor && (
					<Button kind="quiet" onClick={() => setSearch({ actor: undefined })}>
						Show anyone
					</Button>
				)}
			</div>
			{isChoosing && (
				<Choose
					onChoose={(id) => {
						setChoosing(false);
						setSearch({ actor: id });
					}}
					onClose={() => setChoosing(false)}
				/>
			)}
		</fieldset>
	);
}
