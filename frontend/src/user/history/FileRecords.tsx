import { useMutation, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { formatBytes, formatRemaining } from "../../shared/format";
import { formatName } from "../../shared/formats";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { pageLimit, pageSize, usePager } from "../../shared/ui/listSearch";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow } from "../../shared/ui/Records";
import { Empty, Problem } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { download } from "./download";

type File = inferOutput<typeof trpc.files.list>[number];

function describe({ status, format, name, size, kind, isScanned }: File): string {
	if (status === "quarantined") return "Blocked because the virus scan found something";
	if (status === "uploading") return "Upload not finished";

	const type = formatName(format ?? name.split(".").at(-1) ?? "");

	const what = `${type}, ${formatBytes(size)}, ${kind === "result" ? "converted" : "original"}`;

	return isScanned ? what : `${what}. Not scanned for viruses yet, so it cannot be downloaded.`;
}

function FileRow({ file, isMine, mayDelete }: { file: File; isMine: boolean; mayDelete: boolean }) {
	const [isDeleting, setDeleting] = useState(false);
	const get = useMutation({ mutationFn: download });
	const { id, name, expiresAt, createdAt } = file;

	return (
		<RecordRow
			title={name}
			detail={
				<>
					{describe(file)}
					<Problem error={get.error} />
				</>
			}
			facts={
				<>
					<Time at={createdAt} />
					{expiresAt && <Time at={expiresAt}>{formatRemaining(expiresAt)}</Time>}
				</>
			}
			actions={
				<>
					{isMine && file.status === "ready" && file.isScanned && (
						<Button
							busy={get.isPending}
							aria-label={`Download ${name}`}
							onClick={() => get.mutate(id)}
						>
							Download
						</Button>
					)}
					{mayDelete && (
						<Menu label={`More for ${name}`}>
							<MenuItem danger onClick={() => setDeleting(true)}>
								Delete
							</MenuItem>
						</Menu>
					)}
					{isDeleting && (
						<ActionDialog
							title="Delete this file?"
							action="Delete file"
							isDangerous
							done="File deleted."
							run={() => client.files.delete.mutate({ id })}
							onClose={() => setDeleting(false)}
						>
							<p>
								<strong>{name}</strong> will be deleted at once. This cannot be
								undone.
							</p>
						</ActionDialog>
					)}
				</>
			}
		/>
	);
}

interface Props {
	departmentId: string;
	search?: string | undefined;
	/** Somebody else, for people who may see the department's files. */
	ownerId?: string | undefined;
	mayDelete?: boolean;
}

export function FileRecords({ departmentId, search, ownerId, mayDelete = true }: Props) {
	const me = useMe();
	const { after } = useSearch({ strict: false }) as { after?: string };
	const files = useQuery(
		trpc.files.list.queryOptions({
			departmentId,
			limit: pageLimit(pageSize()),
			...(search && { search }),
			...(ownerId && { ownerId }),
			...(after && { cursor: after }),
		}),
	);
	const pages = usePager(files.data ?? [], after);

	return (
		<PagedRecords
			query={files}
			pages={pages}
			what="the files"
			rows="files"
			label="Stored files, newest first"
			empty={
				<Empty title={search ? `No stored file is called "${search}"` : "No stored files"}>
					<p className="muted">
						Files are deleted automatically when their storage time ends.
					</p>
				</Empty>
			}
		>
			{(file) => (
				<FileRow
					key={file.id}
					file={file}
					isMine={file.ownerId === me.id}
					mayDelete={mayDelete}
				/>
			)}
		</PagedRecords>
	);
}
