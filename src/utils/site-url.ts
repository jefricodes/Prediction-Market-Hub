/**
 * Single source of truth for the site's public origin, indexing policy, and
 * canonical URLs.
 *
 * SITE_URL is read from the shell/CI process env first, then the build-time
 * Vite env (`.env`). Changing that one variable swaps the public domain used
 * by canonicals, structured data, robots.txt, the sitemap, and RSS.
 */

export const DEFAULT_SITE_URL = "http://localhost:4321";
export const ROBOTS_INDEX = "index, follow";
export const ROBOTS_NOINDEX = "noindex, nofollow";

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeSiteUrl(raw: unknown): URL | null {
	const value = readString(raw);
	if (!value) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		return new URL(url.origin);
	} catch {
		return null;
	}
}

export function resolveSiteUrl(): URL {
	const processSiteUrl =
		typeof process !== "undefined" && process.env
			? process.env.SITE_URL
			: undefined;
	const buildSiteUrl = import.meta.env?.SITE_URL;
	const configured =
		normalizeSiteUrl(processSiteUrl) ??
		normalizeSiteUrl(buildSiteUrl) ??
		new URL(DEFAULT_SITE_URL);
	return configured;
}

function hostnameFrom(value: string): string {
	const raw = value.split(",")[0]?.trim() ?? "";
	if (!raw) return "";
	try {
		return new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
	} catch {
		return (raw.toLowerCase().split("/")[0]?.split(":")[0] ?? "").replace(/\.$/, "");
	}
}

/** Localhost and Cloudflare Workers preview hosts are never indexable. */
export function isNonIndexableHost(value: string): boolean {
	const host = hostnameFrom(value).replace(/\.$/, "");
	if (!host) return false;
	return (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "127.0.0.1" ||
		host === "::1" ||
		host === "[::1]" ||
		host.endsWith(".workers.dev")
	);
}

export function isIndexingBlocked(url: URL, request?: Request): boolean {
	const siteUrl = resolveSiteUrl();
	if (isNonIndexableHost(siteUrl.hostname)) return true;
	if (isNonIndexableHost(url.hostname)) return true;
	const hostHeader = request?.headers.get("host");
	if (hostHeader && isNonIndexableHost(hostHeader)) return true;
	const forwardedHost = request?.headers.get("x-forwarded-host");
	if (
		forwardedHost &&
		forwardedHost.split(",").some((host) => isNonIndexableHost(host))
	) {
		return true;
	}
	return false;
}

export function resolveRobots(
	pageRobots: string | null | undefined,
	url: URL,
	request?: Request,
): string {
	const explicit = readString(pageRobots)?.toLowerCase();
	if (explicit?.includes("noindex")) return ROBOTS_NOINDEX;
	if (isIndexingBlocked(url, request)) return ROBOTS_NOINDEX;
	return ROBOTS_INDEX;
}

/** Self-referencing canonical URL: configured SITE_URL + clean pathname. */
export function canonicalUrlForPath(pathname: string): string {
	const siteUrl = resolveSiteUrl();
	const path = (pathname.split(/[?#]/, 1)[0] || "/").replace(/\/+$/, "") || "/";
	return new URL(path, `${siteUrl.origin}/`).href;
}

/** Resolve a root-relative path against the configured SITE_URL. */
export function absoluteUrl(path: string): string {
	return new URL(path, `${resolveSiteUrl().origin}/`).href;
}
