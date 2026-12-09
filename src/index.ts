import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

const PLUGIN_NAME = "omp-codex-auto-retry";
const STATUS_KEY = PLUGIN_NAME;
const ENTRY_TYPE = `${PLUGIN_NAME}.retry`;

// ── Settings ────────────────────────────────────────────────────────────

interface RetrySettings {
	maxRetries: number;
	baseDelayMs: number;
	maxDelayMs: number;
	retryableErrors: Record<string, true>;
	notify: boolean;
}

const DEFAULT_SETTINGS: RetrySettings = {
	maxRetries: 3,
	baseDelayMs: 2000,
	maxDelayMs: 30000,
	retryableErrors: { cyber_policy: true },
	notify: true,
};

function loadSettings(_cwd: string, getSettings: () => any): RetrySettings {
	try {
		const all = getSettings();
		const s = all?.pluginSettings?.[PLUGIN_NAME] ?? {};
		const rawErrors =
			typeof s.retryableErrors === "string"
				? s.retryableErrors
				: "cyber_policy";
		return {
			maxRetries: typeof s.maxRetries === "number" ? s.maxRetries : DEFAULT_SETTINGS.maxRetries,
			baseDelayMs: typeof s.baseDelayMs === "number" ? s.baseDelayMs : DEFAULT_SETTINGS.baseDelayMs,
			maxDelayMs: typeof s.maxDelayMs === "number" ? s.maxDelayMs : DEFAULT_SETTINGS.maxDelayMs,
			retryableErrors: Object.fromEntries(
				rawErrors.split(",").map((c: string) => c.trim()).filter(Boolean).map((c: string) => [c, true as const]),
			),
			notify: typeof s.notify === "boolean" ? s.notify : DEFAULT_SETTINGS.notify,
		};
	} catch {
		return DEFAULT_SETTINGS;
	}
}

// ── Retry state ─────────────────────────────────────────────────────────

interface RetryState {
	/** Number of retries already attempted for the current turn. */
	retryCount: number;
	/** The error code that triggered the retry, if any. */
	detectedErrorCode: string | undefined;
}

const INITIAL_STATE: RetryState = { retryCount: 0, detectedErrorCode: undefined };

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Check if an error message contains a known retryable error code.
 * Looks for patterns: `code=cyber_policy`, `"code":"cyber_policy"`, or
 * `Codex error` combined with the code name.
 */
function findErrorCodeInText(
	text: string,
	retryable: Record<string, true>,
): string | undefined {
	for (const code of Object.keys(retryable)) {
		if (
			text.includes(`code=${code}`) ||
			text.includes(`"code":"${code}"`) ||
			text.includes(`code: ${code}`) ||
			(text.includes("Codex error") && text.includes(code))
		) {
			return code;
		}
	}
	return undefined;
}

/**
 * Detect a retryable error code from an assistant message.
 * Checks `errorMessage` first (cheapest), then scans text content blocks.
 */
function detectRetryableError(
	message: unknown,
	retryable: Record<string, true>,
): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const m = message as Record<string, unknown>;

	// Quick check: stopReason must indicate an error
	if (m.stopReason !== "error") return undefined;

	// Primary: provider error message
	if (typeof m.errorMessage === "string") {
		const code = findErrorCodeInText(m.errorMessage, retryable);
		if (code) return code;
	}

	// Fallback: scan text content blocks
	if (Array.isArray(m.content)) {
		for (const block of m.content) {
			if (block && typeof block === "object") {
				const b = block as Record<string, unknown>;
				if (typeof b.text === "string") {
					const code = findErrorCodeInText(b.text, retryable);
					if (code) return code;
				}
			}
		}
	}

	return undefined;
}

function delay(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

// ── Extension ───────────────────────────────────────────────────────────

export default function codexAutoRetry(pi: ExtensionAPI): void {
	let state: RetryState = { ...INITIAL_STATE };
	let settings = DEFAULT_SETTINGS;

	pi.setLabel("Codex Auto-Retry");

	// ── Settings reload ───────────────────────────────────────────────

	function reloadSettings(_event: unknown, ctx: ExtensionContext): void {
		settings = loadSettings(ctx.cwd, () => ctx.ui);
		state = { ...INITIAL_STATE };
	}

	pi.on("session_start", reloadSettings);
	pi.on("session_switch", reloadSettings);

	// ── Reset state on new agent loop (user prompt) ─────────────────

	pi.on("agent_start", () => {
		state = { ...INITIAL_STATE };
	});

	// ── Retry at session_stop (settlement) ──────────────────────────
	//
	// session_stop fires when the main agent is about to settle.
	// last_assistant_message carries the error details.
	// Returning { continue: true } triggers one more provider request.

	pi.on("session_stop", async (event, ctx) => {
		const msg = event.last_assistant_message;
		if (!msg) return;

		const code = detectRetryableError(msg, settings.retryableErrors);
		if (!code) return;

		state.detectedErrorCode = code;

		if (state.retryCount >= settings.maxRetries) {
			if (settings.notify && ctx.hasUI) {
				ctx.ui.setStatus(
					STATUS_KEY,
					`⚠ ${code}: ${settings.maxRetries} retries exhausted`,
				);
			}
			pi.appendEntry(ENTRY_TYPE, {
				action: "exhausted",
				errorCode: code,
				retryCount: state.retryCount,
			});
			state = { ...INITIAL_STATE };
			return;
		}

		const exponential = settings.baseDelayMs * Math.pow(2, state.retryCount);
		const jitter = Math.random() * settings.baseDelayMs * 0.5;
		const delayMs = Math.min(exponential + jitter, settings.maxDelayMs);

		state.retryCount++;

		if (settings.notify && ctx.hasUI) {
			ctx.ui.setStatus(
				STATUS_KEY,
				`↻ ${code}: retry ${state.retryCount}/${settings.maxRetries} in ${(delayMs / 1000).toFixed(1)}s…`,
			);
		}

		pi.appendEntry(ENTRY_TYPE, {
			action: "retry",
			errorCode: code,
			attempt: state.retryCount,
			maxRetries: settings.maxRetries,
			delayMs,
		});

		await delay(delayMs);

		if (settings.notify && ctx.hasUI) {
			ctx.ui.setStatus(
				STATUS_KEY,
				`↻ ${code}: retrying… (${state.retryCount}/${settings.maxRetries})`,
			);
		}

		return { continue: true };
	});

	// ── Clear status on successful agent end ─────────────────────────

	pi.on("agent_end", (_event, ctx) => {
		if (state.retryCount > 0) {
			if (settings.notify && ctx.hasUI) {
				ctx.ui.setStatus(
					STATUS_KEY,
					`✓ recovered after ${state.retryCount} ${state.retryCount === 1 ? "retry" : "retries"}`,
				);
				setTimeout(() => {
					if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, undefined);
				}, 5000);
			}
			pi.appendEntry(ENTRY_TYPE, {
				action: "recovered",
				errorCode: state.detectedErrorCode,
				retryCount: state.retryCount,
			});
			state = { ...INITIAL_STATE };
		}
	});

	// ── Cleanup on shutdown ─────────────────────────────────────────

	pi.on("session_shutdown", () => {
		state = { ...INITIAL_STATE };
	});
}
