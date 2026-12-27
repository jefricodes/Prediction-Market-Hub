import type { APIRoute } from "astro";
import {
	getEmDashCollection,
	getTaxonomyTerms,
	type TaxonomyTerm,
} from "emdash";
import { isIndexingBlocked, resolveSiteUrl } from "../utils/site-url";

export const prerender = false;

const ROOT_PAGE_SLUGS: Record<string, true> = {
	about: true,
	"editorial-policy": true,
	contact: true,
	"privacy-policy": true,
	disclaimer: true,
};

const XML_ESCAPE_PATTERNS = [
	[/&/g, "&amp;"],
	[/</g, "&lt;"],
	[/>/g, "&gt;"],
	[/"/g, "&quot;"],
	[/'/g, "&apos;"],
] as const;

function escapeXml(value: string): string {
	let result = value;
	for (const [pattern, replacement] of XML_ESCAPE_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}

function flattenTerms(terms: TaxonomyTerm[]): TaxonomyTerm[] {
	return terms.flatMap((term) => [term, ...flattenTerms(term.children ?? [])]);
}

function toIsoDate(value: unknown): string | undefined {
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		return value.toISOString();
	}
	if (typeof value === "string" && value) {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
	}
	return undefined;
}

export const GET: APIRoute = async ({ url, request }) => {
	const siteUrl = resolveSiteUrl();

	const [postsResult, pagesResult, tags, categories] = await Promise.all([
		getEmDashCollection("posts", {
			status: "published",
			orderBy: { published_at: "desc" },
			limit: 1000,
		}),
		getEmDashCollection("pages", {
			status: "published",
			orderBy: { updated_at: "desc" },
			limit: 1000,
		}),
		getTaxonomyTerms("tag", { includeCounts: true }),
		getTaxonomyTerms("category", { includeCounts: true }),
	]);

	const entries = new Map<string, string | undefined>();
	const addEntry = (path: string, lastmod?: string) => {
		const loc = new URL(path, `${siteUrl.origin}/`).href;
		entries.set(loc, lastmod);
	};

	const posts = postsResult.entries;
	const pages = pagesResult.entries;
	const latestPostUpdate = posts
		.map((post) => toIsoDate(post.data.updatedAt))
		.filter((date): date is string => Boolean(date))
		.sort()
		.at(-1);
	const latestPageUpdate = pages
		.map((page) => toIsoDate(page.data.updatedAt))
		.filter((date): date is string => Boolean(date))
		.sort()
		.at(-1);

	addEntry("/", [latestPostUpdate, latestPageUpdate].filter(Boolean).sort().at(-1));
	addEntry("/posts", latestPostUpdate);

	for (const post of posts) {
		addEntry(`/posts/${post.id}`, toIsoDate(post.data.updatedAt));
	}

	for (const page of pages) {
		const path =
			ROOT_PAGE_SLUGS[page.id] === true ? `/${page.id}` : `/pages/${page.id}`;
		addEntry(path, toIsoDate(page.data.updatedAt));
	}

	const authorSlugs = new Set<string>();
	for (const post of posts) {
		if (post.data.byline?.slug) authorSlugs.add(post.data.byline.slug);
		for (const credit of post.data.bylines ?? []) {
			if (credit.byline.slug) authorSlugs.add(credit.byline.slug);
		}
	}
	for (const slug of [...authorSlugs].sort()) {
		addEntry(`/authors/${slug}`);
	}

	for (const term of flattenTerms(tags)) {
		if ((term.count ?? 0) > 0) addEntry(`/tag/${term.slug}`);
	}
	for (const term of flattenTerms(categories)) {
		if ((term.count ?? 0) > 0) addEntry(`/category/${term.slug}`);
	}

	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	];
	for (const [loc, lastmod] of entries) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(loc)}</loc>`);
		if (lastmod) lines.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
		lines.push("  </url>");
	}
	lines.push("</urlset>");
	lines.push("");

	const staging = isIndexingBlocked(url, request);
	return new Response(lines.join("\n"), {
		status: 200,
		headers: {
			"Content-Type": "application/xml; charset=utf-8",
			"Cache-Control": staging ? "no-store" : "public, max-age=3600",
		},
	});
};
