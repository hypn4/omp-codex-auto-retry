# omp-codex-auto-retry

Oh My Pi plugin that automatically retries Codex API requests when transient policy errors are encountered.

When an OpenAI Codex response fails with a known error code (e.g. `cyber_policy`), the plugin:

1. Detects the error in the assistant message at settlement
2. Waits a fixed delay (default 2s)
3. Triggers an automatic retry (up to 5 times)

## Install

```bash
omp plugin install github:hypn4/omp-codex-auto-retry
```

## Settings

Configure via `omp plugin settings omp-codex-auto-retry`:

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `maxRetries` | number | `5` | Max retries per turn |
| `delayMs` | number | `2000` | Fixed delay in milliseconds between retries |
| `retryableErrors` | string | `"cyber_policy"` | Comma-separated error codes to retry |
| `notify` | boolean | `true` | Show status messages during retry |

## How it works

The plugin hooks into OMP's extension event system:

- **`agent_end`** — Fires after every agent loop, including error turns. The plugin walks the session branch to find the last assistant message and checks for retryable error codes.
- **`sendMessage({ triggerTurn: true })`** — When a retryable error is detected, sends a hidden message to trigger a new provider request after a delay.

> **Why not `session_stop`?** OMP's `session_stop` event only fires for successful turns (`stopReason: "stop"`). Provider-error turns skip it entirely, so it cannot be used for error retry.

### Error detection

The plugin looks for error codes in two places:

1. **Assistant message `errorMessage`**: The provider error string (e.g. `"Codex error: ... (code=cyber_policy)"`)
2. **Content blocks**: Text content patterns like `code=cyber_policy`, `"code":"cyber_policy"`, or `Codex error` combined with the error code

### Retry behavior

- Fixed 2-second delay between retries (configurable via `delayMs`)
- Up to 5 retries per turn (configurable via `maxRetries`)
- Status bar shows retry progress (↻) and recovery (✓)
- Session metadata entries track retry/recovery/exhaustion for observability

## License

MIT
