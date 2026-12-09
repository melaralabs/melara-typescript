# Melara TypeScript SDK

English | [Русский](https://github.com/melaralabs/melara-typescript/blob/main/README.ru.md)

`@melara/sdk` is the official TypeScript client for the Melara API. It is ESM-only and fully typed, with streaming, tool calling and conversation state built in.

```bash
npm install @melara/sdk
```

## Quick start

```typescript
import { Melara } from '@melara/sdk';

const client = new Melara({
  apiKey: process.env['MELARA_API_KEY'],
  appName: 'Example app',
  appUrl: 'https://example.com',
});

const result = client.callModel({ model: 'your-model-id', input: 'Hello' });
console.log(await result.getText());
```

Pick a model ID from `client.models.list()`.

## Configuration

The client calls Melara's API by default. To use another base URL, set `serverURL` or the `MELARA_BASE_URL` environment variable, including `/v1`. Options passed to the constructor take precedence over the environment.

`appName` and `appUrl` identify your app on every request (sent as `X-Melara-App-Name` and `X-Melara-App-Url`). The `appTitle` and `httpReferer` options are accepted as aliases.

## Timeouts and retries

The client waits as long as a reply takes. To set a limit, pass `timeoutMs` to the client or to a call.

A chat, responses, embeddings, image, speech, transcription or model list request that gets a rate limit (429) or a server error (500, 502 or 503) is tried again for up to 10 seconds, after the wait the server asks for when it gives one; if that wait does not fit in the 10 seconds, the error is returned straight away. Any other error, such as a model that is not found, is not retried, and neither is an image request whose result was already billed. A connection that never reached the server is tried again. A request that times out or loses its connection after it was sent is never sent again, because the first attempt may already have been billed. Realtime requests are never retried. Pass `retryConfig: { strategy: "none" }` to turn retries off, or your own `retryConfig` to change them.

## What you can call

- `chat.send` and `responses.send` (`beta.responses.send` is a deprecated alias)
- `embeddings.generate`
- `models.list`, which returns one page with records under `page.result.data`
- `images.generate`, which returns URL or base64 images
- `tts.createSpeech` for text to speech
- `stt.createTranscriptionMultipart` for speech to text, with an uploaded audio file
- `client.realtime` for live voice and text sessions (below)

## Guardrails

To check one request against guardrails saved in your workspace, name them: `guardrails: ["strict-pii"]` on chat, responses (and `callModel`), embeddings, image, speech and transcription requests. Named guardrails come on top of your key and workspace rules and can never lift them. On transcription their model, routing, privacy and spending rules apply; the audio and the transcript are not checked for content. Realtime sessions take no names; your key and workspace rules still apply there.

To manage them, create a client with a management key and use `client.guardrails`:

```ts
const admin = new Melara({ apiKey: process.env.MELARA_MANAGEMENT_KEY });
const { guardrails } = await admin.guardrails.list({ workspaceId });
await admin.guardrails.create({ workspaceId, name: "strict-pii", requireZdr: true });
```

It also has `get`, `update`, `delete`, `catalog`, `setAssignments`, `addPattern`, `removePattern` and `test`.

Delete Guard and Comment Guard are settings of a saved guardrail. They check the tool calls a model sends back, before your app runs them:

```ts
await admin.guardrails.create({
  workspaceId,
  name: "strict-tools",
  deleteGuard: { action: "block" },
  commentGuard: { action: "refuse", maxLines: 2 },
  shellTools: ["run_script"],
});
```

`shellTools` names your own shell tools, and `null` turns a guard off in that guardrail. Secrets Guard is the `secrets` entry of `contentFilterBuiltins`; an `update` that changes it needs `expectedRevision`. To use them on one request, name the saved guardrail in `guardrails`.

## Tools and agents

`callModel` streams a model response and runs your tools automatically, for up to five steps by default. Several readers can consume the same run, and late readers receive the events they missed. Call `cancel()` or use a stop condition to end a run early.

Human-in-the-loop workflows support approval gates (`requireApproval`, `approveToolCalls`, per-call rejection reasons via `rejectToolCalls: { callId: 'reason' }`, and `requiresApproval()`) as well as manual client-executed tools (`execute: false`, `requiresToolOutput()`, and `toolOutputs` resume) backed by a `StateAccessor`.

## Offline testing and UI streaming

Import deterministic test utilities and the UI message stream adapter from `@melara/sdk/testing`:

```typescript
import {
  createScriptedMelara,
  responsesTextStep,
  toUIMessageStream,
} from '@melara/sdk/testing';

const harness = createScriptedMelara({
  steps: [responsesTextStep('Hello from test')],
});

const result = harness.client.callModel({ model: 'melara/test', input: 'Hi' });
for await (const chunk of toUIMessageStream(result)) {
  // Forward UIMessageChunk events to a chat UI or assert in tests
}
```

## Realtime

`client.realtime.connect({ model })` opens a voice and text session from your server (Node.js 22 or later, or pass a `WebSocket` implementation that accepts headers). Send events with `send()` and iterate the session to receive events. If the connection closes abnormally, it throws `RealtimeError` with a `code` and `reason`.

For a browser app, create a short-lived secret on your server with `client.realtime.clientSecrets.create({ model })`, then open the session in the page with `connectRealtime({ url, clientSecret })`. Your API key never reaches the browser.

## Errors

Payment and permission errors are typed and carry Melara error codes such as `no_credits`, `credits_exhausted` and `files_disabled`, so your app can show its own message. Error details are meant for developers, not for display to end users.

## License

Apache-2.0
