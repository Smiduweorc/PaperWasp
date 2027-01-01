import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { formatMoment } from "../../shared/format";
import { Detail } from "../../shared/ui/Split";
import { Conversion } from "./Conversion";

export function ConversionPage() {
	const { id } = useParams({ from: "/app/history/$id" });
	const { data: job } = useQuery(trpc.jobs.byId.queryOptions({ id }));

	return (
		<Detail
			key={id}
			title={job ? `Conversion from ${formatMoment(job.createdAt)}` : "Conversion"}
			back={
				<Link
					to="/history"
					search={(old) => ({ ...old, files: undefined })}
					state
					resetScroll={false}
				>
					All conversions
				</Link>
			}
		>
			<Conversion id={id} />
		</Detail>
	);
}
