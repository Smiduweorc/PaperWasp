import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { trpc } from "../../shared/api/client";
import { needsConfirmation } from "../../shared/api/errors";
import { count, formatDuration, formatList } from "../../shared/format";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { recordLink } from "../../shared/ui/Records";
import { Time } from "../../shared/ui/Time";
import { FAMILY_CONVERSIONS } from "../../shared/words";
import { mayOpen } from "../places";
import type { Matter } from "./matter";
import {
	brokenMatters,
	infectedMatters,
	keyMatters,
	lostMatters,
	storageMatters,
} from "./systemMatters";

/** The most the server gives in one answer. */
export const COUNTED_MAX = 100;

type Families = inferOutput<typeof trpc.operation.overview>["families"];

/** Longer than this and people notice; the goal is ten seconds. */
const LONG_WAIT_S = 5 * 60;

type Overview = inferOutput<typeof trpc.operation.overview>;

/** Messages are lost for good, so this comes before everything that only waits. */
function webhookMatters(overview: Overview, mayOpenDepartments: boolean): Matter[] {
	const { failingEndpoints: failing, failingDepartments } = overview;
	const [first] = failingDepartments;
	if (failing === 0) return [];

	const names = formatList(failingDepartments.map(({ name }) => name));
	const title = `${count(failing, "webhook")} ${failing === 1 ? "is" : "are"} failing (${names})`;

	return [
		{
			key: "webhooks",
			cell: "failed",
			isText: !mayOpenDepartments || !first,
			title:
				!mayOpenDepartments || !first ? (
					title
				) : failingDepartments.length === 1 ? (
					<Link to="/departments/$id" params={{ id: first.id }} className={recordLink}>
						{title}
					</Link>
				) : (
					<Link to="/departments" className={recordLink}>
						{title}
					</Link>
				),
			detail: "Its messages are not arriving. The leads of the department can fix it in the user app, under Department, Webhooks.",
		},
	];
}

/** The worst kind first: failures, then what stands still, then what is slow. */
function familyMatters(families: Families, withoutWorker: ReadonlySet<string>): Matter[] {
	const failed = families.filter(({ failedLastHour }) => failedLastHour > 0);
	const paused = families.filter(({ pause }) => pause);
	const slow = families.filter(
		({ family, pause, oldestSeconds }) =>
			!pause && !withoutWorker.has(family) && (oldestSeconds ?? 0) > LONG_WAIT_S,
	);

	return [
		...failed.map(
			({ family, failedLastHour }): Matter => ({
				key: `${family} failed`,
				cell: "failed",
				title: (
					<Link
						to="/conversions"
						search={{ status: "failed", family }}
						className={recordLink}
					>
						{count(
							failedLastHour,
							`${FAMILY_CONVERSIONS[family].toLowerCase()} conversion`,
						)}{" "}
						failed
					</Link>
				),
				detail: "In the last hour",
			}),
		),
		...paused.map(
			({ family, pause, waiting }): Matter => ({
				key: `${family} pause`,
				cell: "stopped",
				title: (
					<Link to="/queues" className={recordLink}>
						{FAMILY_CONVERSIONS[family]} conversions are paused
					</Link>
				),
				detail: pause && (
					<>
						Since <Time at={pause.pausedAt} />
						{waiting > 0 && `, ${count(waiting, "file")} waiting`}. Reason:{" "}
						{pause.reason}
					</>
				),
			}),
		),
		...slow.map(
			({ family, waiting, oldestSeconds }): Matter => ({
				key: `${family} wait`,
				cell: "waiting",
				title: (
					<Link to="/queues" className={recordLink}>
						{FAMILY_CONVERSIONS[family]} conversions are slow
					</Link>
				),
				detail: `${count(waiting, "file")} waiting, the oldest for ${formatDuration((oldestSeconds ?? 0) * 1000)}`,
			}),
		),
	];
}

/** Unknown until the person has entered their codes: the sidebar never asks for them. */
export function usePendingApprovals(): number | undefined {
	const me = useMe();
	const pending = useQuery({
		...trpc.approvals.list.queryOptions({ status: "pending", limit: COUNTED_MAX }),
		enabled: may(me, "approvals.decide"),
		refetchInterval: 60_000,
	});

	return pending.data?.filter(({ requestedById }) => requestedById !== me.id).length;
}

/** What waits for this person: requests, and their own account. */
function useOwnMatters(): Matter[] {
	const me = useMe();
	const pending = usePendingApprovals();
	const approvals = useQuery({
		...trpc.approvals.list.queryOptions({ status: "pending", limit: COUNTED_MAX }),
		enabled: may(me, "approvals.decide"),
	});
	const matters: Matter[] = [];

	if (pending) {
		matters.push({
			key: "approvals",
			cell: "waiting",
			title: (
				<Link to="/approvals" className={recordLink}>
					{count(pending, "request")} {pending === 1 ? "needs" : "need"} your approval
				</Link>
			),
			detail: "The changes are not made until you approve them",
		});
	} else if (needsConfirmation(approvals.error) && me.hasAuthenticator) {
		matters.push({
			key: "approvals",
			cell: "waiting",
			title: (
				<Link to="/approvals" className={recordLink}>
					Check for requests that need your approval
				</Link>
			),
			detail: "You have to enter your codes first",
		});
	}
	if (!me.hasAuthenticator && me.permissions.length > 0) {
		matters.push({
			key: "authenticator",
			cell: "waiting",
			title: (
				<Link to="/account" className={recordLink}>
					Add an authenticator app
				</Link>
			),
			detail: "You need one for protected actions, such as changing roles and opening the audit trail",
		});
	}

	return matters;
}

/**
 * Everything that somebody has to act on, the worst first. The sidebar counts the same list
 * as the Overview shows. `query` is not done until each part that the person may see is.
 */
export function useMatters() {
	const me = useMe();
	const operation = useOperation();
	const attention = useQuery({
		...trpc.operation.attention.queryOptions(),
		refetchInterval: 60_000,
	});
	const own = useOwnMatters();
	const data = attention.data;
	const withoutWorker = new Set(data?.queuesWithoutWorker.map(({ family }) => family));
	const matters = [
		...(data ? brokenMatters(data, me) : []),
		...(operation.data ? webhookMatters(operation.data, mayOpen(me, "/departments")) : []),
		...(data ? [...infectedMatters(data), ...lostMatters(data)] : []),
		...(operation.data ? familyMatters(operation.data.families, withoutWorker) : []),
		...(data ? [...storageMatters(data, me), ...keyMatters(data, me)] : []),
		...own,
	];
	const isOperationDone = operation.data !== undefined || !may(me, "operation.view_queues");

	return { matters, operation, query: isOperationDone ? attention : operation };
}

function useOperation() {
	const me = useMe();

	return useQuery({
		...trpc.operation.overview.queryOptions(),
		enabled: may(me, "operation.view_queues"),
		refetchInterval: 15_000,
	});
}
