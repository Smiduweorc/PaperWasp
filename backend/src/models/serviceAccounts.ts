import { type } from "arktype";
import { parseRange } from "../auth/apiKeys";
import { DEPARTMENT_PERMISSIONS } from "../auth/permissions";
import { Name } from "./name";
import { Reason } from "./people";

const Id = type("string.uuid");
const Range = type("string <= 50")
	.narrow((text) => parseRange(text) !== undefined)
	.describe('an address range such as "10.1.0.0/16"');

export const DepartmentScope = type({ departmentId: Id });
export const CreateAccountInput = type({ departmentId: Id, name: Name });
export const AccountInput = type({ serviceAccountId: Id });

const KeyPermissions = type
	.enumerated(...DEPARTMENT_PERMISSIONS)
	.array()
	.atLeastLength(1);
const AllowedRanges = Range.array().atMostLength(20);
const Days = type("1 <= number.integer <= 90");
const keySettings = {
	name: Name,
	permissions: KeyPermissions,
	allowedRanges: AllowedRanges,
	days: Days,
} as const;

export const CreateServiceKeyInput = type({ serviceAccountId: Id, ...keySettings });
/** A person's own key. */
export const CreateKeyInput = type({ departmentId: Id, ...keySettings });
export const KeyInput = type({ keyId: Id });
export const UpdateKeyInput = type({
	keyId: Id,
	"name?": Name,
	"permissions?": KeyPermissions,
	"allowedRanges?": AllowedRanges,
});
export const RegenerateKeyInput = type({ keyId: Id, days: Days });
export const PersonKeysInput = type({ userId: Id });
export const BlockKeysInput = type({
	userId: Id,
	blocked: "boolean",
	/** Also end the keys the person has now. */
	revokeExisting: "boolean",
	reason: Reason,
});
