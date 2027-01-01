import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { formatRemaining } from "../../shared/format";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Cell } from "../../shared/ui/Cell";
import { Fact, Facts } from "../../shared/ui/Facts";
import { Detail } from "../../shared/ui/Split";
import { Loaded, Problem } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { useAction } from "../../shared/useAction";
import { PersonName, useNames, useSentenceNames } from "../names";
import { APPROVAL_WORDS, type Approval, ApprovalText, peopleOf } from "./ApprovalText";
import { requestTitle } from "./requests";

function Decide({ approval, title }: { approval: Approval; title: string }) {
	const [open, setOpen] = useState<"approve" | "refuse" | null>(null);
	const { id: approvalId } = approval;
	const isApproving = open === "approve";

	return (
		<div className="row">
			<Button kind="primary" onClick={() => setOpen("approve")}>
				Approve
			</Button>
			<Button onClick={() => setOpen("refuse")}>Refuse</Button>
			{open && (
				<ActionDialog
					title={isApproving ? `${title}?` : `Refuse this request?`}
					action={isApproving ? "Approve" : "Refuse"}
					asksReason
					done={isApproving ? "Approved." : "Refused."}
					run={(reason) =>
						client.approvals[isApproving ? "approve" : "refuse"].mutate({
							approvalId,
							reason,
						})
					}
					onClose={() => setOpen(null)}
				>
					{!isApproving && <p className="strong">{title}</p>}
					<p>
						{isApproving
							? (ALLOWS_FOR_AN_HOUR[approval.action] ??
								"The change takes effect at once.")
							: "The change is not made. The person who asked for it will see your reason."}
					</p>
				</ActionDialog>
			)}
		</div>
	);
}

/** An approved file is opened by asking again: the server then finds the approval. */
function OpenFile({ approval }: { approval: Approval }) {
	const { fileId } = approval.input as { fileId: string };
	const open = useAction(
		() => client.files.openOthers.mutate({ id: fileId, reason: approval.reason ?? "" }),
		{
			onDone: (result) => {
				if (!result.pending) location.assign(result.url);
			},
		},
	);

	return (
		<div className="stack-tight">
			<div className="row">
				<Button kind="primary" busy={open.isPending} onClick={() => open.mutate(undefined)}>
					Open file
				</Button>
				<span className="muted">{formatRemaining(String(approval.usableUntil))}</span>
			</div>
			<Problem error={open.error} />
		</div>
	);
}

function Withdraw({ approvalId }: { approvalId: string }) {
	const withdraw = useAction(() => client.approvals.withdraw.mutate({ approvalId }), {
		done: "Request withdrawn.",
	});

	return (
		<div className="stack-tight">
			<p>Someone else has to approve or refuse your request.</p>
			<div className="row">
				<Button busy={withdraw.isPending} onClick={() => withdraw.mutate(undefined)}>
					Withdraw request
				</Button>
			</div>
			<Problem error={withdraw.error} />
		</div>
	);
}

const ALLOWS_FOR_AN_HOUR: Record<string, string> = {
	"file.open_others": "The person who asked can open the file for one hour.",
	"service_account.new_key":
		"The person who asked has one hour to create one key. It opens all files of the service account.",
};

function Opened({ approval, title }: { approval: Approval; title: string }) {
	const me = useMe();
	const nameOf = useNames(peopleOf(approval));
	const isMine = approval.requestedById === me.id;
	const isPending = approval.status === "pending";
	const { name, cell } = APPROVAL_WORDS[approval.status];
	const isUsable =
		isMine &&
		approval.action === "file.open_others" &&
		approval.status === "approved" &&
		approval.usableUntil !== null &&
		Date.parse(approval.usableUntil) > Date.now();

	return (
		<>
			<div className="row">
				<Cell state={cell} />
				<p role="status" className="strong">
					{name}
				</p>
			</div>
			<Facts>
				<Fact name="Asked by">
					{isMine ? (
						"You"
					) : (
						<PersonName
							id={approval.requestedById}
							name={nameOf(approval.requestedById)}
						/>
					)}
					, <Time at={approval.createdAt} />
				</Fact>
				<Fact name="Reason">{approval.reason ?? "No reason given"}</Fact>
				{isPending && (
					<Fact name="Expires">
						<Time at={approval.expiresAt} />
					</Fact>
				)}
				{approval.decidedAt && (
					<Fact name="Decided">
						{approval.decidedById &&
							approval.decidedById !== me.id &&
							may(me, "approvals.decide") && (
								<>
									<PersonName
										id={approval.decidedById}
										name={nameOf(approval.decidedById)}
									/>
									,{" "}
								</>
							)}
						<Time at={approval.decidedAt} />
					</Fact>
				)}
				{approval.decisionReason && <Fact name="Answer">{approval.decisionReason}</Fact>}
			</Facts>
			<h3>Requested change</h3>
			<ApprovalText approval={approval} />
			{isUsable && <OpenFile approval={approval} />}
			{isPending && !isMine && may(me, "approvals.decide") && (
				<Decide approval={approval} title={title} />
			)}
			{isPending && isMine && <Withdraw approvalId={approval.id} />}
		</>
	);
}

export function ApprovalPage() {
	const { id } = useParams({ from: "/app/approvals/$id" });
	const search = useSearch({ from: "/app/approvals" });
	const approval = useQuery(trpc.approvals.byId.queryOptions({ approvalId: id }));
	const names = useSentenceNames(approval.data ? peopleOf(approval.data) : []);
	const title = approval.data
		? requestTitle(approval.data.action, approval.data.input, names)
		: "Request";

	return (
		<Detail
			key={id}
			title={title}
			back={
				<Link to="/approvals" search={search} state resetScroll={false}>
					All requests
				</Link>
			}
		>
			<Loaded query={approval} what="the request">
				{(data) => <Opened approval={data} title={title} />}
			</Loaded>
		</Detail>
	);
}
