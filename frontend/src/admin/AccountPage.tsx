import { Account } from "../shared/session/Account";
import { signOut } from "../shared/session/ending";

export const AccountPage = () => <Account onSignOut={signOut} />;
