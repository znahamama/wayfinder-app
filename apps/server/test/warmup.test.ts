import { expect, it } from 'vitest';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { warmUpModel } from '../src/ai/warmup.js';
import { createLogger } from '../src/logger.js';
import { PRICES } from './aiHelpers.js';
import { memoryStream } from './helpers.js';

it('[F16] logs what the warm-up call cost', async () => {
  const { stream, output } = memoryStream();
  await warmUpModel(new FakeModelAdapter([{ text: '' }]), createLogger('info', stream), PRICES);
  expect(JSON.parse(output())).toMatchObject({ inputTokens: 1000, observedCostUsd: 0.003 });
});
