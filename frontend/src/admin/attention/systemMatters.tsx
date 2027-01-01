import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { ReactNode } from "react";
import type { trpc } from "../../shared/api/client";
import { count, formatBytes, formatDuration, formatList } from "../../shared/format";
import type { Me } from "../../shared/session/session";
import { recordLink } from "../../shared/ui/Records";
import { Time } from "../../shared/ui/Time";
import { FAMILY_CONVERSIONS, FAMILY_NAMES } from "../../shared/words";
import { mayOpen } from "../places";
import type { Matter } from "./matter";

export type Attention = inferOutput<typeof trpc.operation.attention>;

const duration = (seconds: number) => formatDuration(seconds * 1000);

/** Nothing gets converted, files are not deleted on time, or events are not sealed. */
export function brokenMatters(attention: Attention, me: Me): Matter[] {
	const { queuesWithoutWorker, unsealedSeconds, overdueSeconds } = attention;
	const matters = queuesWithoutWorker.map(
		({ queue, family, waiting, oldestSeconds }): Matter => ({
			key: `${queue} worker`,
			cell: "failed",
			title: (
				<Link to="/queues" className={recordLink}>
					No worker is running for{" "}
					{queue.endsWith("-large")
						? "large video and audio files"
						: FAMILY_NAMES[family].toLowerCase()}
				</Link>
			),
			detail: `${count(waiting, "file")} waiting, the oldest for ${duration(oldestSeconds)}. Start the worker, or read in its log why it stopped.`,
		}),
	);

	if (unsealedSeconds !== null) {
		const title = "The audit trail is not being sealed";
		const isText = !mayOpen(me, "/audit");
		matters.push({
			key: "seal",
			cell: "failed",
			isText,
			title: isText ? (
				title
			) : (
				<Link to="/audit" className={recordLink}>
					{title}
				</Link>
			),
			detail: `The oldest event without a seal is ${duration(unsealedSeconds)} old. Read the log of the sealer before you change anything.`,
		});
	}
	if (overdueSeconds !== null) {
		matters.push({
			key: "overdue",
			cell: "failed",
			isText: true,
			title: "Expired files are not being deleted",
			detail: `The oldest should have been gone ${duration(overdueSeconds)} ago. Check the storage and the log of the dispatcher.`,
		});
	}

	return matters;
}

export const infectedMatters = ({ infected }: Attention): Matter[] => {
	const files = infected.reduce((sum, one) => sum + one.files, 0);
	if (files === 0) return [];

	return [
		{
			key: "infected",
			cell: "failed",
			title: (
				<Link to="/conversions" search={{ status: "failed" }} className={recordLink}>
					A virus was found in {count(files, "uploaded file")}
				</Link>
			),
			detail: `${formatList(infected.map(({ name }) => name))}, in the last 24 hours. ${files === 1 ? "The file is" : "The files are"} blocked. Talk to whoever uploaded ${files === 1 ? "it" : "them"}.`,
		},
	];
};

export const lostMatters = ({ lostWorkers }: Attention): Matter[] =>
	lostWorkers.map(({ family, times }) => ({
		key: `${family} lost`,
		cell: "failed",
		title: (
			<Link to="/queues" className={recordLink}>
				{FAMILY_CONVERSIONS[family]} workers keep crashing
			</Link>
		),
		detail: `${count(times, "conversion")} lost in the last hour. Check their memory limit and their log.`,
	}));

export function storageMatters({ nearlyFull }: Attention, me: Me): Matter[] {
	const isText = !mayOpen(me, "/departments");

	return nearlyFull.map(({ id, name, bytes, maxBytes }) => {
		const title =
			bytes >= maxBytes
				? `The storage of ${name} is full`
				: `The storage of ${name} is nearly full`;

		return {
			key: `${id} storage`,
			cell: bytes >= maxBytes ? "failed" : "waiting",
			isText,
			title: isText ? (
				title
			) : (
				<Link
					to="/departments/$id"
					params={{ id }}
					search={{ tab: "usage" }}
					className={recordLink}
				>
					{title}
				</Link>
			),
			detail: `${formatBytes(bytes)} of ${formatBytes(maxBytes)} used. When it is full, uploads are refused. The limit is under Settings.`,
		};
	});
}

type Key = Attention["endingKeys"][number];

const ends = ({ name, expiresAt }: Key): ReactNode => (
	<>
		"{name}" ends <Time at={expiresAt} />
	</>
);

/** One line for each person, and one for each department's service accounts. */
export function keyMatters({ endingKeys }: Attention, me: Me): Matter[] {
	const groups = Map.groupBy(endingKeys, ({ userId, departmentId }) => userId ?? departmentId);

	return [...groups].flatMap(([id, keys]): Matter[] => {
		const [first] = keys;
		if (!first) return [];

		const isText = !first.userId || !mayOpen(me, "/people");
		const whose = first.userId ? first.holder : `service accounts in ${first.department}`;
		const title = `${count(keys.length, "API key")} of ${whose} ${keys.length === 1 ? "ends" : "end"} soon`;

		return [
			{
				key: `${id} keys`,
				cell: "waiting",
				isText,
				title: isText ? (
					title
				) : (
					<Link
						to="/people/$id"
						params={{ id }}
						search={{ tab: "keys" }}
						className={recordLink}
					>
						{title}
					</Link>
				),
				detail: (
					<>
						{ends(first)}
						{keys.length > 1 && ", the others later"}.{" "}
						{first.userId
							? "Only its owner can replace it."
							: "The leads can replace it in the user app, under Department."}
					</>
				),
			},
		];
	});
}
