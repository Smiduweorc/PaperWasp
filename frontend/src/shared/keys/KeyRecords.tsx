import type { DepartmentPermission } from "@paperwasp/backend/permissions";
import { type ReactNode, useState } from "react";
import { client } from "../api/client";
import { formatRemaining } from "../format";
import { permissionName } from "../permissions";
import { ActionDialog } from "../ui/ActionDialog";
import { Cell } from "../ui/Cell";
import { Menu, MenuItem } from "../ui/Menu";
import { RecordRow, Records } from "../ui/Records";
import { Time } from "../ui/Time";
import { type ApiKey, EditKeyDialog, ReplaceKeyDialog } from "./KeyDialogs";
import styles from "./KeyRecords.module.css";
import { endsSoon, keyState } from "./ranges";

type Open = "edit" | "replace" | "revoke" | null;

function Lifetime({ apiKey }: { apiKey: ApiKey }) {
	const { revokedAt, expiresAt } = apiKey;
	if (revokedAt) {
		return (
			<span>
				Revoked <Time at={revokedAt} />
			</span>
		);
	}
	if (keyState(apiKey) === "expired") {
		return (
			<span>
				Expired <Time at={expiresAt} />
			</span>
		);
	}

	const left = <Time at={expiresAt}>{formatRemaining(expiresAt)}</Time>;

	return endsSoon(expiresAt) ? <strong className={styles.soon}>Ends soon: {left}</strong> : left;
}

interface Props {
	keys: readonly ApiKey[];
	/** What the caller could give this key. */
	offeredFor: (apiKey: ApiKey) => readonly DepartmentPermission[];
	/** False where the secret would come into the wrong hands. */
	mayReplace: boolean;
	/** Where it works, when that is not clear from the page. */
	placeOf?: (apiKey: ApiKey) => ReactNode;
}

function RevokeDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
	return (
		<ActionDialog
			title={`Revoke ${apiKey.name}?`}
			action="Revoke key"
			isDangerous
			done="Key revoked."
			run={() => client.apiKeys.revoke.mutate({ keyId: apiKey.id })}
			onClose={onClose}
		>
			<p>Programs that use this key stop working at once. This cannot be undone.</p>
		</ActionDialog>
	);
}

function KeyRow({
	apiKey,
	offeredFor,
	mayReplace,
	placeOf,
}: Omit<Props, "keys"> & { apiKey: ApiKey }) {
	const [open, setOpen] = useState<Open>(null);
	const close = () => setOpen(null);
	const isWorking = keyState(apiKey) === "working";
	const { name, prefix, permissions, allowedRanges, lastUsedAt } = apiKey;

	return (
		<RecordRow
			mark={<Cell state={isWorking ? "done" : "stopped"} />}
			title={
				<>
					{name} <code className="muted small">{prefix}...</code>
				</>
			}
			detail={
				<>
					{placeOf && <>{placeOf(apiKey)}: </>}
					{permissions.map(permissionName).join(", ")}
					{allowedRanges.length > 0 && `. Only from ${allowedRanges.join(", ")}`}
				</>
			}
			facts={
				<>
					<Lifetime apiKey={apiKey} />
					<span>
						{lastUsedAt ? (
							<>
								Used <Time at={lastUsedAt} />
							</>
						) : (
							"Never used"
						)}
					</span>
				</>
			}
			actions={
				apiKey.revokedAt === null && (
					<>
						<Menu label={`More for ${name}`}>
							{isWorking && <MenuItem onClick={() => setOpen("edit")}>Edit</MenuItem>}
							{mayReplace && (
								<MenuItem onClick={() => setOpen("replace")}>Replace</MenuItem>
							)}
							{isWorking && (
								<MenuItem danger onClick={() => setOpen("revoke")}>
									Revoke
								</MenuItem>
							)}
						</Menu>
						{open === "edit" && (
							<EditKeyDialog
								apiKey={apiKey}
								offered={offeredFor(apiKey)}
								onClose={close}
							/>
						)}
						{open === "replace" && <ReplaceKeyDialog apiKey={apiKey} onClose={close} />}
						{open === "revoke" && <RevokeDialog apiKey={apiKey} onClose={close} />}
					</>
				)
			}
		/>
	);
}

/** Working keys first; the others stay, so that a program that stopped can be explained. */
export function KeyRecords({ keys, ...rest }: Props) {
	const order = (apiKey: ApiKey) => (keyState(apiKey) === "working" ? 0 : 1);

	return (
		<Records label="API keys">
			{[...keys]
				.sort((a, b) => order(a) - order(b))
				.map((apiKey) => (
					<KeyRow key={apiKey.id} apiKey={apiKey} {...rest} />
				))}
		</Records>
	);
}
