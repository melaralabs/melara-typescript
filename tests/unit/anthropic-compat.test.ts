import { describe, expect, it } from 'vitest';
import { fromClaudeMessages } from '../../src/lib/anthropic-compat.js';

describe('Claude message conversion', () => {
  it('preserves text roles and skips empty content', () => {
    expect(fromClaudeMessages([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'One' }, { type: 'text', text: 'Two' }] },
      { role: 'user', content: [] },
    ])).toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'OneTwo' }]);
  });

  it('preserves tool result ordering, image sources, and text assembly', () => {
    expect(fromClaudeMessages([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_fixture', name: 'lookup', input: { value: 2 } }] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'call_fixture', content: [
          { type: 'text', text: 'One' },
          { type: 'image', source: { type: 'url', url: 'https://example.com/result.webp' } },
          { type: 'text', text: 'Two' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'aW1hZ2U=' } },
        ] },
        { type: 'tool_result', tool_use_id: 'call_empty', content: '' },
        { type: 'tool_result', tool_use_id: 'call_text', content: 'Done' },
        { type: 'text', text: 'Tail' },
        { type: 'image', source: { type: 'url', url: 'https://example.com/input.webp' } },
      ] },
    ])).toEqual([
      { type: 'function_call', callId: 'call_fixture', name: 'lookup', arguments: '{"value":2}', id: 'call_fixture', status: 'completed' },
      { type: 'image_generation_call', id: 'call_fixture-image-0', result: 'https://example.com/result.webp', status: 'completed' },
      { type: 'image_generation_call', id: 'call_fixture-image-1', result: 'data:image/webp;base64,aW1hZ2U=', status: 'completed' },
      { type: 'function_call_output', callId: 'call_fixture', output: 'OneTwo' },
      { type: 'function_call_output', callId: 'call_empty', output: '' },
      { type: 'function_call_output', callId: 'call_text', output: 'Done' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Tail' }, { type: 'input_image', detail: 'auto', imageUrl: 'https://example.com/input.webp' }] },
    ]);
  });
});
