import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

const PLUGIN_NAME = "omp-codex-auto-retry";
const STATUS_KEY = PLUGIN_NAME;
const ENTRY_TYPE = `${PLUGIN_NAME}.retry`;
const RETRY_MESSAGE_TYPE = `${PLUGIN_NAME}.trigger`;

// ── Settings ────────────────────────────────────────────────────────────

interface RetrySettings {
	maxRetries: number;
	delayMs: number;
	retryableErrors: Record<string, true>;
	notify: boolean;
}

const DEFAULT_SETTINGS: RetrySettings = {
	maxRetries: 5,
	delayMs: 2000,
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
			delayMs: typeof s.delayMs === "number" ? s.delayMs : DEFAULT_SETTINGS.delayMs,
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
	retryCount: number;
	detectedErrorCode: string | undefined;
}

const INITIAL_STATE: RetryState = { retryCount: 0, detectedErrorCode: undefined };

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Check if a text contains a known retryable error code.
 * Patterns: `code=cyber_policy`, `"code":"cyber_policy"`, or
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

	// ── Reset state on new user prompt ──────────────────────────────

	pi.on("before_agent_start", (event) => {
		// Only reset for genuine user prompts, not for our retry triggers
		if (event.reason === "prompt" && state.retryCount === 0) {
			state = { ...INITIAL_STATE };
		}
	});

	// ── Retry at agent_end ──────────────────────────────────────────
	//
	// session_stop does NOT fire for provider-error turns.
	// agent_end fires for all turns including errors. We detect the
	// retryable error from the last assistant message and trigger a
	// new turn via sendMessage.

	pi.on("agent_end", async (_event, ctx) => {
		// Extract the last assistant message from the session branch
		const branch = ctx.sessionManager.getBranch();
		const lastEntry = findLastAssistantEntry(branch);
		if (!lastEntry) return;

		const code = detectRetryableError(lastEntry, settings.retryableErrors);
		if (!code) {
			// Successful turn after retries — show recovery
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
			return;
		}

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

		state.retryCount++;

		if (settings.notify && ctx.hasUI) {
			ctx.ui.setStatus(
				STATUS_KEY,
				`↻ ${code}: retry ${state.retryCount}/${settings.maxRetries} in ${(settings.delayMs / 1000).toFixed(1)}s…`,
			);
		}

		pi.appendEntry(ENTRY_TYPE, {
			action: "retry",
			errorCode: code,
			attempt: state.retryCount,
			maxRetries: settings.maxRetries,
			delayMs: settings.delayMs,
		});

		await delay(settings.delayMs);

		if (settings.notify && ctx.hasUI) {
			ctx.ui.setStatus(
				STATUS_KEY,
				`↻ ${code}: retrying… (${state.retryCount}/${settings.maxRetries})`,
			);
		}

		// Trigger a new turn. The model sees conversation history and
		// will produce a fresh response to the original user prompt.
		pi.sendMessage(
			{
				customType: RETRY_MESSAGE_TYPE,
				content: `[auto-retry ${state.retryCount}/${settings.maxRetries}] Provider returned ${code}. Retrying.`,
				display: false,
			},
			{ triggerTurn: true },
		);
	});

	// ── Cleanup on shutdown ─────────────────────────────────────────

	pi.on("session_shutdown", () => {
		state = { ...INITIAL_STATE };
	});
}

// ── Session branch helpers ──────────────────────────────────────────────

/**
 * Walk the session branch backwards to find the last assistant message entry.
 * The branch is an array of session entries; assistant messages have
 * `type: "message"` and a message with `role: "assistant"`.
 */
function findLastAssistantEntry(branch: readonly unknown[]): unknown {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i] as Record<string, unknown> | undefined;
		if (!entry) continue;

		// Session message entry: { type: "message", message: { role: "assistant", ... } }
		if (entry.type === "message") {
			const msg = entry.message as Record<string, unknown> | undefined;
			if (msg?.role === "assistant") return msg;
		}
	}
	return undefined;
}
