// Runs before the first paint, so a page opened in the other theme does not flash. A file of
// its own because the content security policy forbids inline scripts.
try {
	const theme = localStorage.getItem("paperwasp.theme");
	if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
	// Storage is blocked: the system's theme applies.
}
