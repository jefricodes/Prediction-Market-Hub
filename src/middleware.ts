import { defineMiddleware } from "astro:middleware";
import { isIndexingBlocked, ROBOTS_NOINDEX } from "./utils/site-url";

/**
 * Staging / preview guard: every response served on localhost or *.workers.dev
 * (including when SITE_URL points at one of those hosts) carries the
 * X-Robots-Tag header in addition to the page-level meta robots directive.
 */
export const onRequest = defineMiddleware(async (context, next) => {
	const response = await next();
	if (isIndexingBlocked(context.url, context.request)) {
		try {
			response.headers.set("X-Robots-Tag", ROBOTS_NOINDEX);
		} catch {
			const headers = new Headers(response.headers);
			headers.set("X-Robots-Tag", ROBOTS_NOINDEX);
			return new Response(response.body, {
				status: response.status,
				statusText: response.statusText,
				headers,
			});
		}
	}
	return response;
});
