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
import {
	type RawSearch,
	readChoice,
	readFlag,
	readId,
	readOffset,
	readText,
} from "../shared/search";
import { loadMe } from "../shared/session/ending";
import { SignIn } from "../shared/session/SignIn";
import { safePath } from "../shared/session/session";
import { Broken, BrokenAlone, LoadingAlone, NotFound, PageLoading } from "../shared/ui/Lost";
import { readUsageSearch } from "../shared/usage/period";
import { Frame } from "./Frame";
import { DELIVERY_STATES, SHOWN } from "./filters";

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
				title="PaperWasp"
				hasEnded={ended ?? false}
				onSignedIn={() => navigate({ href: safePath(next), replace: true })}
			/>
		);
	},
});

/** Every page behind the sign-in, inside the frame with the four places. */
const app = createRoute({
	getParentRoute: () => root,
	id: "app",
	validateSearch: (raw: RawSearch): { department?: string | undefined } => ({
		department: readId(raw.department),
	}),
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

const home = createRoute({
	getParentRoute: () => app,
	path: "/",
	beforeLoad: () => {
		throw redirect({ to: "/convert", replace: true });
	},
});

const convert = createRoute({
	getParentRoute: () => app,
	path: "/convert",
	validateSearch: (
		raw: RawSearch,
	): { conversion?: string | undefined; files?: number | undefined } => ({
		conversion: readId(raw.conversion),
		files: readOffset(raw.files),
	}),
	component: lazyRouteComponent(() => import("./convert/ConvertPage"), "ConvertPage"),
});

interface HistorySearch {
	show?: (typeof SHOWN)[number] | undefined;
	search?: string | undefined;
	everybody?: true | undefined;
	after?: string | undefined;
}

const history = createRoute({
	getParentRoute: () => app,
	path: "/history",
	validateSearch: (raw: RawSearch): HistorySearch => ({
		show: readChoice(raw.show, SHOWN),
		search: readText(raw.search),
		everybody: readFlag(raw.everybody),
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./history/HistoryPage"), "HistoryPage"),
});

const conversion = createRoute({
	getParentRoute: () => history,
	path: "$id",
	validateSearch: (raw: RawSearch): { files?: number | undefined } => ({
		files: readOffset(raw.files),
	}),
	component: lazyRouteComponent(() => import("./history/ConversionPage"), "ConversionPage"),
});

/** The address that notifications link to. */
const job = createRoute({
	getParentRoute: () => app,
	path: "/jobs/$id",
	beforeLoad: ({ params }) => {
		throw redirect({ to: "/history/$id", params, replace: true });
	},
});

const department = createRoute({
	getParentRoute: () => app,
	path: "/department",
	component: lazyRouteComponent(() => import("./department/DepartmentPage"), "DepartmentPage"),
});

const departmentHome = createRoute({
	getParentRoute: () => department,
	path: "/",
	component: lazyRouteComponent(() => import("./department/DepartmentPage"), "FirstTab"),
});

const members = createRoute({
	getParentRoute: () => department,
	path: "members",
	validateSearch: (raw: RawSearch): { search?: string | undefined } => ({
		search: readText(raw.search),
	}),
	component: lazyRouteComponent(() => import("./department/MembersTab"), "MembersTab"),
});

const member = createRoute({
	getParentRoute: () => members,
	path: "$id",
	validateSearch: (raw: RawSearch): { after?: string | undefined } => ({
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./department/MemberPage"), "MemberPage"),
});

const permissions = createRoute({
	getParentRoute: () => department,
	path: "permissions",
	validateSearch: (raw: RawSearch): { for?: string | undefined } => ({ for: readId(raw.for) }),
	component: lazyRouteComponent(() => import("./department/OtherTabs"), "PermissionsTab"),
});

const apiKeys = createRoute({
	getParentRoute: () => department,
	path: "api-keys",
	component: lazyRouteComponent(() => import("./department/ApiKeysTab"), "ApiKeysTab"),
});

const webhooks = createRoute({
	getParentRoute: () => department,
	path: "webhooks",
	component: lazyRouteComponent(() => import("./department/WebhooksTab"), "WebhooksTab"),
});

const webhook = createRoute({
	getParentRoute: () => webhooks,
	path: "$id",
	validateSearch: (
		raw: RawSearch,
	): { status?: (typeof DELIVERY_STATES)[number] | undefined; after?: string | undefined } => ({
		status: readChoice(raw.status, DELIVERY_STATES),
		after: readId(raw.after),
	}),
	component: lazyRouteComponent(() => import("./department/WebhookPage"), "WebhookPage"),
});

const limits = createRoute({
	getParentRoute: () => department,
	path: "limits",
	component: lazyRouteComponent(() => import("./department/OtherTabs"), "LimitsTab"),
});

const usage = createRoute({
	getParentRoute: () => department,
	path: "usage",
	validateSearch: readUsageSearch,
	component: lazyRouteComponent(() => import("./department/UsageTab"), "UsageTab"),
});

const account = createRoute({
	getParentRoute: () => app,
	path: "/account",
	component: lazyRouteComponent(() => import("./AccountPage"), "AccountPage"),
});

const unknown = createRoute({
	getParentRoute: () => app,
	path: "$",
	component: () => <NotFound way={<Link to="/convert">Go to Convert</Link>} />,
});

const routeTree = root.addChildren([
	signIn,
	app.addChildren([
		home,
		convert,
		history.addChildren([conversion]),
		job,
		department.addChildren([
			departmentHome,
			members.addChildren([member]),
			permissions,
			apiKeys,
			webhooks.addChildren([webhook]),
			limits,
			usage,
		]),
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
