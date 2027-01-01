import "../shared/styles";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { onSessionEnded, queryClient } from "../shared/api/client";
import { forgetMe } from "../shared/session/ending";
import { router } from "./router";

onSessionEnded(() => {
	forgetMe();
	const { pathname, href } = router.state.location;
	if (pathname !== "/sign-in") {
		void router.navigate({ to: "/sign-in", search: { next: href, ended: true } });
	}
});

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>,
);
