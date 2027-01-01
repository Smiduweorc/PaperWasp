import { getTableColumns, type SQL, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { type AuditEvent, auditEvents } from "../db/schema";
import { canonical } from "./seal";

/** With all six digits of the seconds, which a JavaScript Date would drop. */
const exactly = (column: SQL | typeof auditEvents.at) =>
	sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const columns = {
	...getTableColumns(auditEvents),
	at: exactly(auditEvents.at),
	xid: sql<string>`${auditEvents.xid}::text`,
};

type ExactEvent = Record<keyof AuditEvent, unknown>;

/**
 * Every column of the event. Empty ones are left out, so that adding a column to the table
 * does not change the text of events that were sealed before.
 */
export function eventLine(event: ExactEvent): string {
	const filled = Object.entries(event).filter(([, value]) => value !== null);

	return canonical(Object.fromEntries(filled));
}

export function selectExact(tx: Pick<Transaction, "select">) {
	return tx.select(columns).from(auditEvents);
}

/** The sealed order: by transaction, then by id. */
export async function linesOfTransactions(
	tx: Pick<Transaction, "select">,
	fromXid: bigint,
	toXid: bigint,
): Promise<string[]> {
	const rows = await selectExact(tx)
		.where(sql`${auditEvents.xid} >= ${fromXid} and ${auditEvents.xid} < ${toXid}`)
		.orderBy(auditEvents.xid, auditEvents.id);

	return rows.map(eventLine);
}
