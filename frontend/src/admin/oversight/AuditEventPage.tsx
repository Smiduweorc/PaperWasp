import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { CopyButton } from "../../shared/ui/Copy";
import { Fact, Facts } from "../../shared/ui/Facts";
import { Detail } from "../../shared/ui/Split";
import { Loaded } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { DepartmentName, PersonName, useSentenceNames } from "../names";
import { type AuditEvent, LOOK_ONCE } from "./auditQuery";
import { eventFacts } from "./eventFacts";
import { eventTitle, isPerson, peopleInEvent } from "./eventTitle";

const SMALLEST_STEP_MS = 1;

const TARGETS: Record<string, (id: string) => ReactNode> = {
	role: (id) => (
		<Link to="/roles/$id" params={{ id }}>
			The role
		</Link>
	),
	job: (id) => (
		<Link to="/conversions" search={{ about: id }}>
			The conversion
		</Link>
	),
	task: (id) => (
		<Link to="/conversions/$id" params={{ id }}>
			The conversion
		</Link>
	),
	file: (id) => (
		<Link to="/conversions" search={{ about: id }}>
			The conversion of this file
		</Link>
	),
	approval: (id) => (
		<Link to="/approvals/$id" params={{ id }}>
			The request
		</Link>
	),
};

function Opened({ event }: { event: AuditEvent }) {
	const me = useMe();
	const { targetType, targetId, actorId } = event;
	const names = useSentenceNames(peopleInEvent(event));
	const { approvalId } = event.detail as { approvalId?: string };
	const target = targetType && targetId && TARGETS[targetType]?.(targetId);

	return (
		<>
			<Facts>
				<Fact name="Result">{event.result === "allowed" ? "Allowed" : "Refused"}</Fact>
				<Fact name="When">
					<Time at={event.at} />
				</Fact>
				<Fact name="Who">
					{actorId ? (
						<PersonName id={actorId} name={names.person(actorId)} />
					) : event.serviceAccountId ? (
						"A service account"
					) : (
						"PaperWasp"
					)}
					{event.apiKeyId && ", with an API key"}
				</Fact>
				{targetId && isPerson(event) && (
					<Fact name="About">
						<PersonName id={targetId} name={names.person(targetId)} />
					</Fact>
				)}
				{target && <Fact name="About">{target}</Fact>}
				{approvalId && (
					<Fact name="Approval">
						<Link to="/approvals/$id" params={{ id: approvalId }}>
							The request
						</Link>
					</Fact>
				)}
				{event.departmentId && (
					<Fact name="Department">
						<DepartmentName id={event.departmentId} />
					</Fact>
				)}
				{event.address && <Fact name="Network address">{event.address}</Fact>}
				{eventFacts(event, names).map(({ name, values }) => (
					<Fact key={name} name={name}>
						{values.length === 1 ? (
							values[0]
						) : (
							<ul>
								{values.map((value) => (
									<li key={value}>{value}</li>
								))}
							</ul>
						)}
					</Fact>
				))}
			</Facts>
			<div className="row">
				{targetId && may(me, "audit.view_all") && (
					<Link to="/audit" search={{ target: targetId }}>
						All events about this
					</Link>
				)}
				<CopyButton text={JSON.stringify(event, null, "\t")} label="Copy as JSON" />
			</div>
		</>
	);
}

export function AuditEventPage() {
	const { id } = useParams({ from: "/app/audit/$id" });
	const { at } = useSearch({ from: "/app/audit/$id" });
	const search = useSearch({ from: "/app/audit" });
	const events = useQuery(
		trpc.audit.list.queryOptions(
			{
				from: at ?? "",
				to: at ? new Date(Date.parse(at) + SMALLEST_STEP_MS).toISOString() : "",
				limit: 100,
				// Whoever sees one department only has to name it here as well.
				...(search.department && { departmentId: search.department }),
			},
			{ ...LOOK_ONCE, enabled: at !== undefined },
		),
	);
	const event = events.data?.find((one) => one.id === id);
	const names = useSentenceNames(event ? peopleInEvent(event) : []);

	return (
		<Detail
			key={id}
			title={event ? eventTitle(event, names) : "Event"}
			back={
				<Link to="/audit" search={search} state resetScroll={false}>
					All events
				</Link>
			}
		>
			{at === undefined ? (
				<p>This link is incomplete. Find the event in the list instead.</p>
			) : (
				<Loaded query={events} what="the event">
					{() =>
						event ? (
							<Opened event={event} />
						) : (
							<p>
								This event was not found. Old events are only kept in the sealed
								archive.
							</p>
						)
					}
				</Loaded>
			)}
		</Detail>
	);
}
