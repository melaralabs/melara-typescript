# Melara TypeScript SDK

[English](https://github.com/melaralabs/melara-typescript/blob/main/README.md) | Русский

`@melara/sdk` - официальный TypeScript-клиент для Melara API. Поставляется только в формате ESM, полностью типизирован и включает стриминг, вызовы инструментов и управление состоянием диалога.

```bash
npm install @melara/sdk
```

## Быстрый старт

```typescript
import { Melara } from '@melara/sdk';

const client = new Melara({
  apiKey: process.env['MELARA_API_KEY'],
  appName: 'Example app',
  appUrl: 'https://example.com',
});

const result = client.callModel({ model: 'your-model-id', input: 'Привет' });
console.log(await result.getText());
```

Выберите идентификатор модели из `client.models.list()`.

## Конфигурация

По умолчанию клиент обращается к API Melara. Чтобы задать другой базовый URL, передайте `serverURL` или переменную окружения `MELARA_BASE_URL` (включая `/v1`). Параметры конструктора имеют приоритет над окружением.

`appName` и `appUrl` идентифицируют приложение в каждом запросе (`X-Melara-App-Name` и `X-Melara-App-Url`). Поддерживаются также псевдонимы `appTitle` и `httpReferer`.

## Таймауты и повторы

По умолчанию время ожидания ответа не ограничено. Чтобы задать лимит, передайте `timeoutMs` в клиент или отдельный вызов.

Запросы chat, responses, embeddings, images, speech, transcription и models при 429 или серверных ошибках (500, 502, 503) повторяются до 10 секунд с учетом паузы от сервера; если пауза превышает 10 секунд, ошибка возвращается сразу. Остальные ошибки и уже тарифицированные генерации изображений не повторяются. Неудавшееся подключение повторяется; таймаут или разрыв соединения после отправки запроса не повторяется, чтобы избежать повторного списания. Realtime-запросы не повторяются. Передайте `retryConfig: { strategy: "none" }`, чтобы отключить повторы, или собственный `retryConfig`.

## Возможности

- `chat.send` и `responses.send` (`beta.responses.send` сохранен как устаревший псевдоним)
- `embeddings.generate`
- `models.list`, возвращает страницу с записями в `page.result.data`
- `images.generate` (URL или base64)
- `tts.createSpeech` для синтеза речи
- `stt.createTranscriptionMultipart` для расшифровки аудиофайлов
- `client.realtime` для голосовых и текстовых сессий в реальном времени

## Гардрейлы

Чтобы проверить один запрос по сохраненным гардрейлам рабочего пространства, укажите `guardrails: ["strict-pii"]` в запросах chat, responses (и `callModel`), embeddings, images, speech и transcription. Именованные гардрейлы дополняют правила ключа и рабочего пространства и не могут их ослаблять. В транскрибации действуют правила моделей, маршрутизации, приватности и лимитов; аудио и расшифровка не фильтруются. В realtime-сессиях действуют правила ключа и рабочего пространства.

Для управления гардрейлами создайте клиент с ключом управления и используйте `client.guardrails`:

```ts
const admin = new Melara({ apiKey: process.env.MELARA_MANAGEMENT_KEY });
const { guardrails } = await admin.guardrails.list({ workspaceId });
await admin.guardrails.create({ workspaceId, name: "strict-pii", requireZdr: true });
```

Доступны также методы `get`, `update`, `delete`, `catalog`, `setAssignments`, `addPattern`, `removePattern` и `test`.

Delete Guard и Comment Guard проверяют вызовы инструментов модели до их выполнения вашим приложением:

```ts
await admin.guardrails.create({
  workspaceId,
  name: "strict-tools",
  deleteGuard: { action: "block" },
  commentGuard: { action: "refuse", maxLines: 2 },
  shellTools: ["run_script"],
});
```

`shellTools` задает ваши shell-инструменты, а `null` отключает защиту. Secrets Guard настраивается через запись `secrets` в `contentFilterBuiltins`; при обновлении требуется `expectedRevision`.

## Инструменты и агенты

`callModel` стримит ответ модели и автоматически выполняет инструменты (до 5 шагов по умолчанию). Один запуск могут читать несколько потребителей одновременно, а подключившиеся позже получают пропущенные события. Для ранней остановки используйте `cancel()` или условие остановки.

Сценарии с участием человека поддерживают подтверждение вызовов (`requireApproval`, `approveToolCalls`, причины отказа по каждому вызову через `rejectToolCalls: { callId: 'reason' }`, `requiresApproval()`) и клиентские инструменты (`execute: false`, `requiresToolOutput()`, возобновление через `toolOutputs`) на базе `StateAccessor`.

## Офлайн-тестирование и UI-стриминг

Импортируйте детерминированные утилиты тестирования и адаптер потока UI-сообщений из `@melara/sdk/testing`:

```typescript
import {
  createScriptedMelara,
  responsesTextStep,
  toUIMessageStream,
} from '@melara/sdk/testing';

const harness = createScriptedMelara({
  steps: [responsesTextStep('Привет из теста')],
});

const result = harness.client.callModel({ model: 'melara/test', input: 'Привет' });
for await (const chunk of toUIMessageStream(result)) {
  // Передайте чанки UIMessageChunk в чат-интерфейс или проверьте в тесте
}
```

## Realtime

`client.realtime.connect({ model })` открывает серверную голосовую или текстовую сессию (Node.js 22+ или собственная реализация `WebSocket` с поддержкой заголовков). Отправляйте события методом `send()` и читайте поток в цикле. Аварийное закрытие выбрасывает `RealtimeError` с `code` и `reason`.

Для браузера создайте короткоживущий секрет на сервере через `client.realtime.clientSecrets.create({ model })`, а затем откройте сессию в браузере с `connectRealtime({ url, clientSecret })`. Ваш API-ключ не попадает в браузер.

## Ошибки

Ошибки оплаты и доступа типизированы и содержат коды Melara (`no_credits`, `credits_exhausted`, `files_disabled` и др.). Подробности ошибок предназначены для разработчиков, не для показа конечным пользователям.

## Лицензия

Apache-2.0
