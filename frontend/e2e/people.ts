/** Who and what the seeded database holds. Fixed ids, so that tests can open pages by them. */
const id = (last: number) => `00000000-0000-4000-8000-${String(last).padStart(12, "0")}`;

export const DEPARTMENTS = { design: id(1), legal: id(2), archive: id(3) };
export const ROLES = {
	operator: id(11),
	departmentLead: id(12),
	auditor: id(13),
	keyMaker: id(14),
};
export const PEOPLE = {
	ada: { id: id(21), email: "ada@example.com", name: "Ada Lovelace" },
	grace: { id: id(22), email: "grace@example.com", name: "Grace Hopper" },
	/** Leads Design and is in Legal as well. */
	lin: { id: id(23), email: "lin@example.com", name: "Lin Chen" },
	/** Only converts files. */
	tom: { id: id(24), email: "tom@example.com", name: "Tom Becker" },
	/** Has no department yet. */
	nora: { id: id(25), email: "nora@example.com", name: "Nora Quinn" },
	/** Runs the queues, and nothing else. */
	omar: { id: id(26), email: "omar@example.com", name: "Omar Haddad" },
	/** Gets and loses roles in the tests, which ends her sessions. */
	mei: { id: id(27), email: "mei@example.com", name: "Mei Tanaka" },
} as const;
export type PersonKey = keyof typeof PEOPLE;

export const JOBS = {
	running: id(101),
	finished: id(102),
	mixed: id(103),
	failed: id(104),
	stopped: id(105),
};
export const FAILED_TASK = id(301);
export const RESULT_FILE = id(401);
export const WEBHOOKS = { working: id(501), failing: id(502) };
export const APPROVALS = { role: id(601), file: id(602), decided: id(603) };
export const AUDIT_EVENT = id(701);
/** Not in the database. */
export const NOBODY = id(999);
