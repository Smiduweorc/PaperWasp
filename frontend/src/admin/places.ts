import type { Permission } from "@paperwasp/backend/permissions";
import { may } from "../shared/session/departments";
import type { Me } from "../shared/session/session";
import type { IconName } from "../shared/ui/PlaceIcon";

interface Place {
	to: string;
	name: string;
	icon: IconName;
	/** One of these is enough. Empty: everybody who can sign in. */
	needs: readonly Permission[];
}

/** The navigation, in its order. Quick search finds the same entries. */
export const PLACES = [
	{
		group: undefined,
		places: [
			{ to: "/", name: "Overview", icon: "overview", needs: [] },
			{ to: "/usage", name: "Usage", icon: "usage", needs: ["usage.view"] },
		],
	},
	{
		group: "Organisation",
		places: [
			{ to: "/people", name: "People", icon: "people", needs: ["people.view"] },
			{ to: "/roles", name: "Roles", icon: "roles", needs: ["people.view"] },
			{
				to: "/departments",
				name: "Departments",
				icon: "department",
				needs: ["departments.manage", "department.members", "department.overrides"],
			},
		],
	},
	{
		group: "Operation",
		places: [
			{ to: "/queues", name: "Queues", icon: "queues", needs: ["operation.view_queues"] },
			{
				to: "/conversions",
				name: "Conversions",
				icon: "conversions",
				needs: ["operation.view_queues"],
			},
		],
	},
	{
		group: "Oversight",
		places: [
			{ to: "/approvals", name: "Approvals", icon: "approvals", needs: [] },
			{
				to: "/audit",
				name: "Audit trail",
				icon: "audit",
				needs: ["audit.view_all", "audit.view_department"],
			},
		],
	},
	{
		group: undefined,
		places: [
			{ to: "/settings", name: "Settings", icon: "settings", needs: ["settings.manage"] },
			{ to: "/account", name: "Account", icon: "account", needs: [] },
		],
	},
] as const satisfies { group: string | undefined; places: Place[] }[];

export type PlacePath = (typeof PLACES)[number]["places"][number]["to"];

/** A department permission counts when the person has it in any of their departments. */
export const holds = (me: Me, permission: Permission): boolean =>
	may(me, permission) ||
	me.departments.some(({ permissions }) =>
		(permissions as readonly Permission[]).includes(permission),
	);

export const mayOpen = (me: Me, path: PlacePath): boolean => {
	const place = PLACES.flatMap((group): readonly Place[] => group.places).find(
		({ to }) => to === path,
	);

	return (
		place !== undefined &&
		(place.needs.length === 0 || place.needs.some((one) => holds(me, one)))
	);
};

export const placesFor = (me: Me) =>
	PLACES.map(({ group, places }) => ({
		group,
		places: (places as readonly { to: PlacePath; name: string; icon: IconName }[]).filter(
			({ to }) => mayOpen(me, to),
		),
	})).filter(({ places }) => places.length > 0);
