import type { Permission } from "@paperwasp/backend/permissions";

interface Description {
	name: string;
	/** What somebody with it can do, in words that need no explanation. */
	about: string;
}

export const PERMISSION_TEXT: Record<Permission, Description> = {
	"files.convert": {
		name: "Convert files",
		about: "Upload, convert and download their own files.",
	},
	"files.view_department": {
		name: "See the department's conversions",
		about: "See who converted what, and usage figures. File contents stay hidden.",
	},
	"files.cancel_others": {
		name: "Stop others' conversions",
		about: "Stop conversions of anyone in the department.",
	},
	"files.delete_others": {
		name: "Delete others' files",
		about: "Delete files of anyone in the department.",
	},
	"files.open_others": {
		name: "Open others' files",
		about: "Open files of other people after giving a reason. The owner gets an email.",
	},
	"department.members": {
		name: "Manage members",
		about: "Add people to the department and remove them.",
	},
	"department.webhooks": {
		name: "Manage webhooks",
		about: "Send messages about conversions to other systems or Discord.",
	},
	"department.service_accounts": {
		name: "Manage service accounts",
		about: "Create accounts and API keys for the department's programs.",
	},
	"department.retention": {
		name: "Set storage times",
		about: "Choose how long the department's files are kept.",
	},
	"department.overrides": {
		name: "Manage department permissions",
		about: "Allow or deny permissions for roles and people in this department.",
	},
	"audit.view_department": {
		name: "See the department's audit trail",
		about: "See who did what in the department.",
	},
	"operation.view_queues": {
		name: "See conversions and queues",
		about: "See how much is waiting, running and failing everywhere.",
	},
	"operation.retry_tasks": {
		name: "Retry failed conversions",
		about: "Start a failed conversion again.",
	},
	"operation.pause_converters": {
		name: "Pause conversions",
		about: "Pause and resume one type of conversion for everyone.",
	},
	"operation.view_errors": {
		name: "See error details",
		about: "Read the converter's error output for a failed file.",
	},
	"account.api_keys": {
		name: "Create own API keys",
		about: "Create keys that let programs convert files for this person.",
	},
	"api_keys.manage": {
		name: "Manage people's API keys",
		about: "Limit and revoke people's keys, or block a person from creating them.",
	},
	"usage.view": { name: "See usage", about: "See statistics for all departments and people." },
	"people.view": {
		name: "See people and roles",
		about: "See everyone's name, email address and roles.",
	},
	"people.invite": { name: "Invite people", about: "Create accounts for new people." },
	"people.edit": {
		name: "Edit people",
		about: "Change names and email addresses, and reset authenticator apps.",
	},
	"people.disable": {
		name: "Disable people",
		about: "Disable an account, enable it again, or sign a person out.",
	},
	"departments.manage": {
		name: "Manage departments",
		about: "Create departments and see all of them.",
	},
	"quotas.manage": {
		name: "Set limits",
		about: "Set how large files can be and how many can wait, for each department.",
	},
	"settings.manage": {
		name: "Change settings",
		about: "Change the settings of the whole installation.",
	},
	"roles.manage": {
		name: "Manage roles",
		about: "Create, change and give roles below their own.",
	},
	"audit.view_all": {
		name: "See the whole audit trail",
		about: "See who did what in every department, and check that no entry was altered.",
	},
	"audit.export": {
		name: "Export the audit trail",
		about: "Download the audit trail as a file.",
	},
	"approvals.decide": {
		name: "Approve requests",
		about: "Approve or refuse what needs a second person.",
	},
	administrator: {
		name: "Administrator",
		about: "Everything above, in every department, except opening others' files.",
	},
};

export const PERMISSION_GROUPS: { name: string; permissions: Permission[] }[] = [
	{
		name: "Files",
		permissions: [
			"files.convert",
			"files.view_department",
			"files.cancel_others",
			"files.delete_others",
			"files.open_others",
		],
	},
	{
		name: "Department",
		permissions: [
			"department.members",
			"department.overrides",
			"department.service_accounts",
			"department.webhooks",
			"department.retention",
			"audit.view_department",
		],
	},
	{
		name: "Operation",
		permissions: [
			"operation.view_queues",
			"operation.view_errors",
			"operation.retry_tasks",
			"operation.pause_converters",
			"usage.view",
		],
	},
	{
		name: "People",
		permissions: ["people.view", "people.invite", "people.edit", "people.disable"],
	},
	{ name: "API keys", permissions: ["account.api_keys", "api_keys.manage"] },
	{
		name: "Organisation",
		permissions: ["departments.manage", "quotas.manage", "settings.manage", "roles.manage"],
	},
	{ name: "Oversight", permissions: ["approvals.decide", "audit.view_all", "audit.export"] },
	{ name: "Everything", permissions: ["administrator"] },
];

export const permissionName = (permission: string): string =>
	PERMISSION_TEXT[permission as Permission]?.name ?? permission;

/** Finds "delete" in the name as well as in the description. */
export function matches(permission: Permission, search: string): boolean {
	const { name, about } = PERMISSION_TEXT[permission];

	return `${name} ${about}`.toLowerCase().includes(search.trim().toLowerCase());
}
