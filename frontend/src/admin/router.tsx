import {
	createRootRoute,
	createRoute,
	createRouter,
	Link,
	lazyRouteComponent,
	Outlet,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { type RawSearch, readChoice, readFlag, readId, readText } from "../shared/search";
import { loadMe } from "../shared/session/ending";
import { SignIn } from "../shared/session/SignIn";
import { safePath } from "../shared/session/session";
import { Broken, BrokenAlone, LoadingAlone, NotFound, PageLoading } from "../shared/ui/Lost";
import { readUsageSearch, type UsageSearch } from "../shared/usage/period";
import { FAMILIES, type Family } from "../shared/words";
import { Frame } from "./Frame";
import {
	APPROVAL_STATES,
	AUDIT_RESULTS,
	DEPARTMENT_TABS,
	PERSON_TABS,
	ROLE_TABS,
	TASK_STATES,
} from "./filters";

const root = createRootRoute({
	component: Outlet,
	errorComponent: BrokenAlone,
});

const signIn = createRoute({
	getParentRoute: () => root,
	path: "/sign-in",
	validateSearch: (raw: RawSearch): { next?: string | undefined; ended?: true | undefined } => ({
		next: typeof raw.next === "string" ? raw.next : undefined,
		ended: readFlag(raw.ended),
	}),
	component: function SignInPage() {
		const { next, ended } = signIn.useSearch();
		const navigate = useNavigate();

		return (
			<SignIn
				title="PaperWasp administration"
				hasEnded={ended ?? false}
				onSignedIn={() => navigate({ href: safePath(next), replace: true })}
			/>
		);
	},
});

const app = createRoute({
	getParentRoute: () => root,
	id: "app",
	beforeLoad: async ({ location }) => {
		if (await loadMe()) return;

		throw redirect({
			to: "/sign-in",
			search: location.pathname === "/" ? {} : { next: location.href },
		});
	},
	component: Frame,
	errorComponent: BrokenAlone,
	pendingComponent: LoadingAlone,
});

const overview = createRoute({
	getParentRoute: () => app,
	path: "/",
	component: lazyRouteComponent(() => import("./Overview"), "Overview"),
});

const usage = createRoute({
	getParentRoute: () => app,
	path: "/usage",
	validateSearch: (raw: RawSearch): UsageSearch & { department?: string | undefined } => ({
		...readUsageSearch(raw),
		department: readId(raw.department),
	}),
	component: lazyRouteComponent(() => import("./UsagePage"), "UsagePage"),
});

interface ListSearch {
	search?: string | undefined;
	after?: string | undefined;
}

const people = createRoute({
	getParentRoute: () => app,
	path: "/people",
	validateSearch: (
		raw: RawSearch,
	): ListSearch & { invite?: string | undefined; into?: string | undefined } => ({
		search: readText(raw.search),
		after: readId(raw.after),
		// Opens the invitation with this name or address, for this department.
		invite: readText(raw.invite),
		into: readId(raw.into),
	}),
	component: lazyRouteComponent(() => import("./people/PeoplePage"), "PeoplePage"),
});

const person = createRoute({
	getParentRoute: () => people,
	path: "$id",
	validateSearch: (
		raw: RawSearch,
	): UsageSearch & { tab?: (typeof PERSON_TABS)[number] | undefined } => ({
		...readUsageSearch(raw),
		tab: readChoice(raw.tab, PERSON_TABS),
	}),
	component: lazyRouteComponent(() => import("./people/PersonPage"), "PersonPage"),
});

const roles = createRoute({
	getParentRoute: () => app,
	path: "/roles",
	component: lazyRouteComponent(() => import("./roles/RolesPage"), "RolesPage"),
});

const role = createRoute({
	getParentRoute: () => roles,
	path: "$id",
	validateSearch: (
		raw: RawSearch,
	): ListSearch & { tab?: (typeof ROLE_TABS)[number] | undefined } => ({
		tab: readChoice(raw.tab, ROLE_TABS),
		search: readText(raw.search),
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./roles/RolePage"), "RolePage"),
});

const departments = createRoute({
	getParentRoute: () => app,
	path: "/departments",
	component: lazyRouteComponent(() => import("./departments/DepartmentsPage"), "DepartmentsPage"),
});

const department = createRoute({
	getParentRoute: () => departments,
	path: "$id",
	validateSearch: (
		raw: RawSearch,
	): UsageSearch & {
		tab?: (typeof DEPARTMENT_TABS)[number] | undefined;
		search?: string | undefined;
		for?: string | undefined;
	} => ({
		...readUsageSearch(raw),
		tab: readChoice(raw.tab, DEPARTMENT_TABS),
		search: readText(raw.search),
		for: readId(raw.for),
	}),
	component: lazyRouteComponent(() => import("./departments/DepartmentPage"), "DepartmentPage"),
});

const queues = createRoute({
	getParentRoute: () => app,
	path: "/queues",
	component: lazyRouteComponent(() => import("./operation/QueuesPage"), "QueuesPage"),
});

interface ConversionSearch {
	status?: (typeof TASK_STATES)[number] | undefined;
	family?: Family | undefined;
	about?: string | undefined;
	after?: string | undefined;
}

const conversions = createRoute({
	getParentRoute: () => app,
	path: "/conversions",
	validateSearch: (raw: RawSearch): ConversionSearch => ({
		status: readChoice(raw.status, TASK_STATES),
		family: readChoice(raw.family, FAMILIES),
		about: readId(raw.about),
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./operation/ConversionsPage"), "ConversionsPage"),
});

const conversion = createRoute({
	getParentRoute: () => conversions,
	path: "$id",
	component: lazyRouteComponent(() => import("./operation/ConversionPage"), "ConversionPage"),
});

const approvals = createRoute({
	getParentRoute: () => app,
	path: "/approvals",
	validateSearch: (
		raw: RawSearch,
	): {
		status?: (typeof APPROVAL_STATES)[number] | "all" | undefined;
		mine?: true | undefined;
		after?: string | undefined;
	} => ({
		status: readChoice(raw.status, [...APPROVAL_STATES, "all"] as const),
		mine: readFlag(raw.mine),
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./oversight/ApprovalsPage"), "ApprovalsPage"),
});

const approval = createRoute({
	getParentRoute: () => approvals,
	path: "$id",
	component: lazyRouteComponent(() => import("./oversight/ApprovalPage"), "ApprovalPage"),
});

export interface AuditSearch {
	action?: string | undefined;
	result?: (typeof AUDIT_RESULTS)[number] | undefined;
	actor?: string | undefined;
	target?: string | undefined;
	department?: string | undefined;
	from?: string | undefined;
	to?: string | undefined;
	after?: string | undefined;
	/** Also the events that somebody opened or checked the trail. */
	looks?: true | undefined;
}
const readDay = (value: unknown) => readUsageSearch({ from: value }).from;

const audit = createRoute({
	getParentRoute: () => app,
	path: "/audit",
	validateSearch: (raw: RawSearch): AuditSearch => ({
		action: readText(raw.action),
		result: readChoice(raw.result, AUDIT_RESULTS),
		actor: readId(raw.actor),
		target: readText(raw.target),
		department: readId(raw.department),
		from: readDay(raw.from),
		to: readDay(raw.to),
		after: readId(raw.after),
		looks: readFlag(raw.looks),
	}),
	component: lazyRouteComponent(() => import("./oversight/AuditPage"), "AuditPage"),
});

const auditEvent = createRoute({
	getParentRoute: () => audit,
	path: "$id",
	// The server finds events by time, not by id, so the link carries both.
	validateSearch: (raw: RawSearch): { at?: string | undefined } => ({
		at: typeof raw.at === "string" && !Number.isNaN(Date.parse(raw.at)) ? raw.at : undefined,
	}),
	component: lazyRouteComponent(() => import("./oversight/AuditEventPage"), "AuditEventPage"),
});

const settings = createRoute({
	getParentRoute: () => app,
	path: "/settings",
	component: lazyRouteComponent(() => import("./SettingsPage"), "SettingsPage"),
});

const settingsHistory = createRoute({
	getParentRoute: () => app,
	path: "/settings/history",
	validateSearch: (raw: RawSearch): { after?: string | undefined } => ({
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./SettingsPage"), "SettingsHistoryPage"),
});

const account = createRoute({
	getParentRoute: () => app,
	path: "/account",
	component: lazyRouteComponent(() => import("./AccountPage"), "AccountPage"),
});

const unknown = createRoute({
	getParentRoute: () => app,
	path: "$",
	component: () => <NotFound way={<Link to="/">Go to the overview</Link>} />,
});

const routeTree = root.addChildren([
	signIn,
	app.addChildren([
		overview,
		usage,
		people.addChildren([person]),
		roles.addChildren([role]),
		departments.addChildren([department]),
		queues,
		conversions.addChildren([conversion]),
		approvals.addChildren([approval]),
		audit.addChildren([auditEvent]),
		settings,
		settingsHistory,
		account,
		unknown,
	]),
]);

export const router = createRouter({
	routeTree,
	defaultPreload: "intent",
	scrollRestoration: true,
	defaultPendingComponent: PageLoading,
	defaultErrorComponent: ({ error }) => <Broken error={error} />,
});

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}
