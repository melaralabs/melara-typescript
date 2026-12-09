import { describe, expect, it } from 'vitest';
import { betaResponsesSend } from '../../src/funcs/betaResponsesSend.js';
import { responsesSend } from '../../src/funcs/responsesSend.js';
import { Melara } from '../../src/sdk/sdk.js';

describe('SDK namespaces', () => {
  const client = new Melara({ apiKey: 'YOUR_API_KEY' });
  it('exposes Responses and its maintained beta alias', () => {
    expect(client.responses.send).toBeTypeOf('function');
    expect(client.beta.responses.send).toBeTypeOf('function');
    expect(betaResponsesSend).toBe(responsesSend);
  });
  it('keeps unsupported analytics out of the customer client', () => {
    expect(client).not.toHaveProperty('analytics');
  });
});
