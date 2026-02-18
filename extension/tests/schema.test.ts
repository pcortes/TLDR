import { describe, expect, it } from 'vitest';

import { validateTLDRResponse } from '../src/background/schema';

function validPayload() {
  return {
    tldr: 'A concise summary in two sentences.',
    article_type: 'news',
    main_arguments: ['Argument one', 'Argument two'],
    key_assumptions: ['Assumption one'],
    conclusions: ['Conclusion one'],
    notable_evidence: ['Evidence one'],
    unrepresented_perspectives: ['Missing voice one'],
    framing_signals: {
      confidence: 0.5,
      flags: [
        {
          quote: 'exact quote',
          description: 'framing explanation'
        }
      ]
    }
  };
}

describe('validateTLDRResponse', () => {
  it('accepts a valid schema payload', () => {
    const payload = validPayload();
    expect(validateTLDRResponse(payload)).toEqual(payload);
  });

  it('rejects unknown top-level fields', () => {
    const payload = {
      ...validPayload(),
      extra_field: 'not allowed'
    };

    expect(() => validateTLDRResponse(payload)).toThrow(/Unexpected field/);
  });

  it('rejects invalid constraints', () => {
    const payload = validPayload();
    payload.main_arguments = ['a', 'b', 'c', 'd', 'e'];

    expect(() => validateTLDRResponse(payload)).toThrow(/main_arguments/);
  });

  it('rejects out-of-range framing confidence', () => {
    const payload = validPayload();
    payload.framing_signals.confidence = 1.5;

    expect(() => validateTLDRResponse(payload)).toThrow(/framing_signals.confidence/);
  });
});
