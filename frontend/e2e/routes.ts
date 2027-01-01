import { APPROVALS, DEPARTMENTS, FAILED_TASK, JOBS, PEOPLE, ROLES, WEBHOOKS } from "./people.ts";

/** Every address, with the main heading and, where a record is open, the second one. */
export type Route = [path: string, heading: string, record?: string | RegExp];

const inDesign = `department=${DEPARTMENTS.design}`;

export const USER_ROUTES: Route[] = [
	["/convert", "Convert"],
	[`/convert?conversion=${JOBS.running}`, "Convert"],
	["/history", "History"],
	["/history?show=files", "History"],
	[`/history/${JOBS.mixed}`, "History", /^Conversion from/],
	[`/department/members?${inDesign}`, "Department"],
	[`/department/members/${PEOPLE.tom.id}?${inDesign}`, "Department", "Tom Becker"],
	[`/department/permissions?${inDesign}`, "Department"],
	[`/department/api-keys?${inDesign}`, "Department"],
	[`/department/webhooks?${inDesign}`, "Department"],
	[`/department/webhooks/${WEBHOOKS.failing}?${inDesign}`, "Department", "Channel #conversions"],
	[`/department/limits?${inDesign}`, "Department"],
	[`/department/usage?${inDesign}`, "Department"],
	["/account", "Account"],
	["/no-such-page", "Page not found"],
];

export const ADMIN_ROUTES: Route[] = [
	["/", "Overview"],
	["/usage", "Usage"],
	["/people", "People"],
	[`/people/${PEOPLE.lin.id}`, "People", "Lin Chen"],
	[`/people/${PEOPLE.lin.id}?tab=keys`, "People", "Lin Chen"],
	[`/people/${PEOPLE.lin.id}?tab=usage`, "People", "Lin Chen"],
	["/roles", "Roles"],
	[`/roles/${ROLES.auditor}`, "Roles", "Auditor"],
	[`/roles/${ROLES.departmentLead}?tab=members`, "Roles", "Department lead"],
	["/departments", "Departments"],
	[`/departments/${DEPARTMENTS.design}`, "Departments", "Design"],
	[`/departments/${DEPARTMENTS.design}?tab=permissions`, "Departments", "Design"],
	[`/departments/${DEPARTMENTS.design}?tab=limits`, "Departments", "Design"],
	[`/departments/${DEPARTMENTS.design}?tab=usage`, "Departments", "Design"],
	["/queues", "Queues"],
	["/conversions?status=failed", "Conversions"],
	[`/conversions/${FAILED_TASK}`, "Conversions", "PowerPoint (PPTX) to PDF"],
	["/approvals", "Approvals"],
	[`/approvals/${APPROVALS.decided}`, "Approvals", "Change the settings of the organisation"],
	["/audit", "Audit trail"],
	["/settings", "Settings"],
	["/settings/history", "Earlier settings"],
	["/account", "Account"],
	["/no-such-page", "Page not found"],
];
