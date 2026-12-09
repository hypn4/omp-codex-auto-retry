# omp-codex-auto-retry

Oh My Pi plugin that automatically retries Codex API requests when transient policy errors are encountered.

When an OpenAI Codex response fails with a known error code (e.g. `cyber_policy`), the plugin:

1. Detects the error via the provider stream event or message content
2. Waits with exponential backoff
3. Edits the error message out of context
4. Triggers an automatic retry

## Install

```bash
omp plugin add omp-codex-auto-retry
```

Or add to `~/.omp/plugins/package.json`:

```json
{
  "dependencies": {
    "omp-codex-auto-retry": "github:hypn4/omp-codex-auto-retry"
  }
}
```

Then `cd ~/.omp/plugins && bun install`.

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

- **`session_stop`** — Detects retryable error codes in `last_assistant_message` and returns `{ continue: true }` to trigger another provider request
- **`agent_end`** — Clears the retry status after a successful recovery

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
