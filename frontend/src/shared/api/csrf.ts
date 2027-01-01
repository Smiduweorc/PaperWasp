/** The one cookie a script may read. The server wants it back as a header. */
export function csrfToken(): string | undefined {
	return document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/)?.[1];
}
