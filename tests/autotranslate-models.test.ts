import test from 'node:test';
import assert from 'node:assert/strict';
import { GEMINI_MODELS, buildGeminiRequestBody, geminiThinking } from '../src/lib/autoTranslateCore.ts';

test('subtitle translation uses live Gemini models with fast thinking settings', () => {
  // gemini-2.x answer 404 now; using them made every translation fall back to free Google Translate
  assert.ok(GEMINI_MODELS.every((m) => !/gemini-2\./.test(m)));
  assert.deepEqual(geminiThinking('gemini-3.8-flash'), { thinkingLevel: 'low' });
  assert.deepEqual(geminiThinking('gemini-3.5-flash-lite'), { thinkingLevel: 'minimal' });
  const body = buildGeminiRequestBody({ texts: ['Hi'], model: GEMINI_MODELS[0] }) as any;
  assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
});

test('hearing-impaired labels and sound notes are dropped before translating', async () => {
  const { stripHearingTags } = await import('../src/lib/autoTranslateCore.ts');
  assert.equal(stripHearingTags('[NARRATOR] And just like\nthat. Everything changed.'), 'And just like\nthat. Everything changed.');
  assert.equal(stripHearingTags('[BULLY] [snickering] Where is\nthe sacrilege now?'), 'Where is\nthe sacrilege now?');
  assert.equal(stripHearingTags('[snickering]'), '');
  assert.equal(stripHearingTags('- (EREN) Run!\n- MIKASA: Wait!'), '- Run!\n- Wait!');
  assert.equal(stripHearingTags('(sighs)'), '');
  assert.equal(stripHearingTags('I said (quietly) no.'), 'I said (quietly) no.');
  assert.equal(stripHearingTags('<i>Hello there.</i>'), '<i>Hello there.</i>');
  assert.equal(stripHearingTags('OK: fine'), 'OK: fine');
});
