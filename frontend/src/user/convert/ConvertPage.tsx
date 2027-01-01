import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";
import { trpc } from "../../shared/api/client";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { useStore } from "../../shared/store";
import { Button, buttonClass } from "../../shared/ui/Button";
import { Page } from "../../shared/ui/Page";
import { Empty, Loaded, Notice } from "../../shared/ui/States";
import { useDepartment } from "../department";
import { DepartmentSelect } from "../Frame";
import { Conversion } from "../history/Conversion";
import { Choices } from "./Choices";
import { catalogueQuery, formatOf } from "./catalogue";
import { DropArea } from "./DropArea";
import { addFiles, change, draft, uploads } from "./store";

function LeftOut() {
	const { leftOut } = useStore(draft);

	return (
		<div role="status">
			{leftOut.length > 0 && (
				<Notice tone="care">
					{leftOut.map(({ reason, names }) => (
						<p key={reason}>
							{reason} Not added: <strong>{names.slice(0, 3).join(", ")}</strong>
							{names.length > 3 && ` and ${names.length - 3} more`}
						</p>
					))}
					<Button onClick={() => change({ leftOut: [] })}>OK</Button>
				</Notice>
			)}
		</div>
	);
}

function NewConversion({ departmentId }: { departmentId: string }) {
	const catalogue = useQuery(catalogueQuery);
	const settings = useQuery(trpc.settings.get.queryOptions({ departmentId }));
	const items = useSyncExternalStore(uploads.subscribe, uploads.items);
	const isEmpty = items.length === 0;
	// Without the settings files could be taken that the server then refuses.
	const formats = settings.isPending ? { ...catalogue, data: undefined } : catalogue;

	return (
		<div className="stack reading">
			{isEmpty && (
				<div className="narrow">
					<DepartmentSelect />
				</div>
			)}
			<Loaded query={formats} what="the formats" isPage>
				{(known) => (
					<>
						<DropArea
							isLarge={isEmpty}
							onFiles={(files) =>
								addFiles(
									files,
									departmentId,
									(name) => formatOf(known, name),
									settings.data?.effective.allowedInputs ?? null,
								)
							}
						/>
						<LeftOut />
						{!isEmpty && (
							<Choices
								catalogue={known}
								items={items}
								limits={settings.data?.effective}
							/>
						)}
					</>
				)}
			</Loaded>
		</div>
	);
}

/** Opens a conversion that has just been started, also when it started on another page. */
function useOpenStarted() {
	const { started } = useStore(draft);
	const navigate = useNavigate();

	useEffect(() => {
		if (!started) return;
		draft.set({ started: undefined });
		void navigate({ to: "/convert", search: { conversion: started } });
	}, [started, navigate]);
}

export function ConvertPage() {
	const me = useMe();
	const { conversion } = useSearch({ from: "/app/convert" });
	const { departmentId: usedDepartment } = useStore(draft);
	const chosen = useDepartment();
	const departmentId = usedDepartment ?? chosen;
	useOpenStarted();

	if (conversion) {
		return (
			<Page
				title="Convert"
				action={
					<Link to="/convert" className={buttonClass("primary")}>
						Convert more files
					</Link>
				}
			>
				<div className="reading">
					<Conversion key={conversion} id={conversion} isNew />
				</div>
			</Page>
		);
	}

	const mayConvert = departmentId && mayHere(me, "files.convert", departmentId);

	return (
		<Page title="Convert">
			{mayConvert ? (
				<NewConversion departmentId={departmentId} />
			) : (
				<>
					<div className="narrow">
						<DepartmentSelect />
					</div>
					<Empty
						title={
							departmentId
								? "You do not have permission to convert files in this department"
								: "You are not in a department yet"
						}
					>
						<p>
							Ask your administrator to {departmentId ? "allow it" : "add you to one"}
							.
						</p>
					</Empty>
				</>
			)}
		</Page>
	);
}
