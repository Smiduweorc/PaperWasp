import type { ReactNode } from "react";
import { describeError } from "../api/errors";
import { Button } from "./Button";
import { Page } from "./Page";
import { Loading } from "./States";
import { Wasp } from "./Wasp";

/** `way` is a link to where the person can go on. */
export function NotFound({ way }: { way: ReactNode }) {
	return (
		<Page title="Page not found">
			<Wasp line="i looked in every cell. no such page." />
			<p>The link may be old or mistyped.</p>
			<p>{way}</p>
		</Page>
	);
}

export function NoAccess({ way }: { way: ReactNode }) {
	return (
		<Page title="No access">
			<p>
				You do not have permission to open this page. Ask an administrator if you need it.
			</p>
			<p>{way}</p>
		</Page>
	);
}

/** A page that broke, or that could not be loaded. */
export function Broken({ error }: { error: unknown }) {
	return (
		<Page title="This page could not be loaded">
			<Wasp />
			<p>{describeError(error)}</p>
			<div>
				<Button kind="primary" onClick={() => location.reload()}>
					Reload the page
				</Button>
			</div>
		</Page>
	);
}

/** While the code of a page is on its way, after a second. */
export const PageLoading = () => <Loading what="the page" isPage />;

/** The same two before the frame with the navigation is there. */
export const BrokenAlone = ({ error }: { error: unknown }) => (
	<main className="alone">
		<Broken error={error} />
	</main>
);

export const LoadingAlone = () => (
	<main className="alone">
		<PageLoading />
	</main>
);
