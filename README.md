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
| `maxRetries` | number | `3` | Max retries per turn |
| `baseDelayMs` | number | `2000` | Base delay before first retry (doubles each attempt) |
| `maxDelayMs` | number | `30000` | Maximum delay between retries |
| `retryableErrors` | string | `"cyber_policy"` | Comma-separated error codes to retry |
| `notify` | boolean | `true` | Show status messages during retry |

## How it works

The plugin hooks into OMP's extension event system:

- **`provider_stream_event`** — Intercepts raw Codex stream events to detect error codes early
- **`message_end`** — Fallback detection by scanning message text for error code patterns
- **`agent_before_settle`** — When the agent is about to settle with an error outcome, the plugin edits out the error message from context and sets `continue: true` to trigger another provider request
- **`turn_end`** — Clears the retry status after a successful recovery

### Error detection

The plugin looks for error codes in two places:

1. **Stream events**: Codex `type: "error"` and `type: "response.failed"` events with a `.code` or `.error.code` field
2. **Message text**: Patterns like `code=cyber_policy`, `"code":"cyber_policy"`, or `Codex error` combined with the error code

### Retry behavior

- Exponential backoff: `baseDelayMs × 2^attempt` with 25% random jitter
- Error messages are edited out of LLM context via `context_edit` entries so the model retries cleanly
- Status bar shows retry progress (↻) and recovery (✓)
- Session metadata entries track retry/recovery/exhaustion for observability

## License

MIT
