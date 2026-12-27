import type { APIRoute } from "astro";
import { getSiteSettings, type SiteSettings } from "emdash";
import { isIndexingBlocked, resolveSiteUrl } from "../utils/site-url";

export const prerender = false;

const AI_TRAINING_CRAWLERS = [
	"Amazonbot",
	"Applebot-Extended",
	"Bytespider",
	"CCBot",
	"ClaudeBot",
	"Google-Extended",
	"GPTBot",
	"meta-externalagent",
];

const AI_TRAINING_RULES = [
	"# Disallow AI training",
	"User-agent: *",
	"Content-Signal: search=yes, ai-train=no",
	"Disallow:",
	...AI_TRAINING_CRAWLERS.flatMap((agent) => ["", `User-agent: ${agent}`, "Disallow: /"]),
].join("\n");

export const GET: APIRoute = async ({ url, request }) => {
	const siteUrl = resolveSiteUrl();
	const sitemapUrl = `${siteUrl.origin}/sitemap.xml`;
	const staging = isIndexingBlocked(url, request);

	if (staging) {
		const body = [
			"# Environment: staging / preview — search engines are asked not to index this site.",
			"User-agent: *",
			"Disallow: /",
			"",
			`Sitemap: ${sitemapUrl}`,
			"",
		].join("\n");
		return new Response(body, {
			status: 200,
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
			},
		});
	}

	let settings: Partial<SiteSettings> | null = null;
	try {
		settings = await getSiteSettings();
	} catch {
		settings = null;
	}
	const disallowAiTraining = settings?.seo?.disallowAiTraining === true;
	const customRobots = settings?.seo?.robotsTxt?.trim();

	let body: string;
	if (customRobots) {
		body = customRobots;
		if (disallowAiTraining && !body.includes("Content-Signal:")) {
			body = `${body}\n\n${AI_TRAINING_RULES}`;
		}
		if (!body.toLowerCase().includes("sitemap:")) {
			body = `${body}\n\nSitemap: ${sitemapUrl}`;
		}
	} else {
		body = [
			"User-agent: *",
			"Allow: /",
			"",
			"# Disallow admin and API routes",
			"Disallow: /_emdash/",
			"",
			...(disallowAiTraining ? [AI_TRAINING_RULES, ""] : []),
			`Sitemap: ${sitemapUrl}`,
			"",
		].join("\n");
	}

	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "public, max-age=86400",
		},
	});
};
