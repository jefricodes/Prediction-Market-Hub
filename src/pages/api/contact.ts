import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

export const prerender = false;

const CONTACT_TOPICS = [
	"Factual Correction",
	"Article Suggestion",
	"General Inquiry",
] as const;
type ContactTopic = (typeof CONTACT_TOPICS)[number];

const MAX_NAME_LENGTH = 120;
const MAX_EMAIL_LENGTH = 254;
const MIN_MESSAGE_LENGTH = 10;
const MAX_MESSAGE_LENGTH = 2000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CREATE_CONTACT_MESSAGES_TABLE = `
CREATE TABLE IF NOT EXISTS contact_messages (
	id TEXT PRIMARY KEY NOT NULL,
	name TEXT NOT NULL,
	email TEXT NOT NULL,
	topic TEXT NOT NULL,
	message TEXT NOT NULL,
	created_at TEXT NOT NULL
)`;

const INSERT_CONTACT_MESSAGE = `
INSERT INTO contact_messages (id, name, email, topic, message, created_at)
VALUES (?, ?, ?, ?, ?, ?)`;

type ContactRuntimeEnv = Cloudflare.Env & {
	RESEND_API_KEY?: string;
	CONTACT_TO_EMAIL?: string;
	CONTACT_FROM_EMAIL?: string;
};

interface ContactValidationErrors {
	name?: string;
	email?: string;
	topic?: string;
	message?: string;
}

function jsonResponse(
	data: unknown,
	status = 200,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...extraHeaders,
		},
	});
}

async function readPayload(request: Request): Promise<Record<string, unknown> | null> {
	const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
	try {
		if (contentType.includes("application/json")) {
			const data: unknown = await request.json();
			if (!data || typeof data !== "object" || Array.isArray(data)) return null;
			// Boundary cast: a JSON object body; every field is checked with getString().
			const payload = data as Record<string, unknown>;
			return payload;
		}
		if (contentType.includes("form")) {
			const formData = await request.formData();
			const result: Record<string, unknown> = {};
			for (const [key, value] of formData.entries()) {
				result[key] = typeof value === "string" ? value : "";
			}
			return result;
		}
	} catch {
		return null;
	}
	return null;
}

function getString(payload: Record<string, unknown>, key: string): string {
	const value = payload[key];
	return typeof value === "string" ? value : "";
}

function isContactTopic(value: string): value is ContactTopic {
	return CONTACT_TOPICS.some((topic) => topic === value);
}

function validateContactPayload(payload: Record<string, unknown>): {
	values?: {
		name: string;
		email: string;
		topic: ContactTopic;
		message: string;
	};
	errors: ContactValidationErrors;
} {
	const name = getString(payload, "name").trim();
	const email = getString(payload, "email").trim();
	const topic = getString(payload, "topic").trim();
	const message = getString(payload, "message").trim();
	const errors: ContactValidationErrors = {};

	if (!name) {
		errors.name = "Please enter your name.";
	} else if (name.length > MAX_NAME_LENGTH) {
		errors.name = `Name must be ${MAX_NAME_LENGTH} characters or fewer.`;
	}

	if (!email) {
		errors.email = "Please enter your email address.";
	} else if (
		email.length > MAX_EMAIL_LENGTH ||
		!EMAIL_PATTERN.test(email)
	) {
		errors.email = "Please enter a valid email address.";
	}

	if (!topic || !isContactTopic(topic)) {
		errors.topic = "Please choose a valid topic.";
	}

	if (!message) {
		errors.message = "Please enter a message.";
	} else if (message.length < MIN_MESSAGE_LENGTH) {
		errors.message = `Your message must be at least ${MIN_MESSAGE_LENGTH} characters.`;
	} else if (message.length > MAX_MESSAGE_LENGTH) {
		errors.message = `Your message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`;
	}

	if (Object.keys(errors).length > 0 || !isContactTopic(topic)) {
		return { errors };
	}

	return {
		values: { name, email, topic, message },
		errors,
	};
}

async function maybeForwardContactMessage(
	runtimeEnv: ContactRuntimeEnv,
	message: {
		id: string;
		name: string;
		email: string;
		topic: ContactTopic;
		message: string;
		createdAt: string;
	},
): Promise<void> {
	const apiKey = runtimeEnv.RESEND_API_KEY?.trim();
	const toEmail = runtimeEnv.CONTACT_TO_EMAIL?.trim();
	if (!apiKey || !toEmail) return;

	const fromEmail =
		runtimeEnv.CONTACT_FROM_EMAIL?.trim() ||
		"Prediction Market Hub <onboarding@resend.dev>";
	const text = [
		`Topic: ${message.topic}`,
		`Name: ${message.name}`,
		`Email: ${message.email}`,
		`Received: ${message.createdAt}`,
		"",
		message.message,
	].join("\n");

	try {
		const response = await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				from: fromEmail,
				to: [toEmail],
				reply_to: message.email,
				subject: `[Contact] ${message.topic} — ${message.name}`,
				text,
			}),
		});
		if (!response.ok) {
			console.error(
				"Contact email forwarding failed with status",
				response.status,
			);
		}
	} catch (error) {
		console.error("Contact email forwarding failed", error);
	}
}

export const POST: APIRoute = async ({ request }) => {
	const payload = await readPayload(request);
	if (!payload) {
		return jsonResponse({ ok: false, error: "Invalid request body." }, 400);
	}

	// Silently accept and discard honeypot submissions without touching D1.
	if (getString(payload, "website").trim().length > 0) {
		return jsonResponse({ ok: true });
	}

	const { values, errors } = validateContactPayload(payload);
	if (!values) {
		return jsonResponse(
			{
				ok: false,
				error: "Please review the highlighted fields and try again.",
				fieldErrors: errors,
			},
			400,
		);
	}

	const runtimeEnv: ContactRuntimeEnv = env;
	let database: D1Database | undefined;
	try {
		database = runtimeEnv.DB;
	} catch {
		database = undefined;
	}
	if (!database) {
		console.error("Contact form submission failed: D1 DB binding unavailable.");
		return jsonResponse(
			{ ok: false, error: "The contact form is temporarily unavailable." },
			500,
		);
	}

	const id = crypto.randomUUID();
	const createdAt = new Date().toISOString();
	const record = {
		id,
		...values,
		createdAt,
	};

	try {
		await database.prepare(CREATE_CONTACT_MESSAGES_TABLE).run();
		await database
			.prepare(INSERT_CONTACT_MESSAGE)
			.bind(
				record.id,
				record.name,
				record.email,
				record.topic,
				record.message,
				record.createdAt,
			)
			.run();
	} catch (error) {
		console.error("Contact form submission could not be saved.", error);
		return jsonResponse(
			{ ok: false, error: "We couldn't save your message right now. Please try again later." },
			500,
		);
	}

	// Forwarding is optional and best-effort: the message is already stored in D1.
	await maybeForwardContactMessage(runtimeEnv, record);

	return jsonResponse({ ok: true });
};

export const ALL: APIRoute = () =>
	jsonResponse(
		{ ok: false, error: "Method not allowed." },
		405,
		{ Allow: "POST" },
	);
