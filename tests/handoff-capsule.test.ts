import { describe, expect, it } from 'vitest';
import { extractHandoffSections, renderCapsule, type HandoffSections } from '@/lib/handoff';
import { DEFAULT_CAPSULE_OPTIONS, type Conversation, type Message } from '@/lib/types';

const TRANSCRIPT_LIMIT = 40_000;

function transcriptFor(messages: Message[]): string {
  const conversation: Conversation = {
    provider: 'chatgpt',
    title: 'Transcript boundary test',
    url: 'https://example.com',
    model: null,
    messages,
    structured: true,
  };
  return extractHandoffSections(conversation).transcript;
}

function hasUnpairedSurrogate(text: string): boolean {
  return Array.from(text).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code >= 0xd800 && code <= 0xdfff;
  });
}

const FULL_SECTIONS: HandoffSections = {
  title: 'Capsule Section Test',
  providerName: 'Claude',
  problem: 'UNIQUE_PROBLEM_TEXT: Fix token refresh race condition.',
  tried: ['UNIQUE_TRIED_TEXT: Added mutex around refresh call.'],
  decisions: ['UNIQUE_DECISION_TEXT: Keep refresh logic in background worker.'],
  code: ['```ts\n// UNIQUE_CODE_TEXT\nexport const refreshOnce = () => true;\n```'],
  next: ['UNIQUE_NEXT_TEXT: Add regression test for concurrent tabs.'],
  latest: 'UNIQUE_LATEST_TEXT: Verify all existing auth tests still pass.',
  transcript: 'UNIQUE_TRANSCRIPT_TEXT: Full raw conversation transcript.',
};

describe('renderCapsule optional sections (#69)', () => {
  it('includes all six summary sections by default and omits full transcript', () => {
    const { text } = renderCapsule(FULL_SECTIONS);

    expect(text).toContain('# Context handoff: Capsule Section Test');
    expect(text).toContain('## Problem / Goal');
    expect(text).toContain('UNIQUE_PROBLEM_TEXT');
    expect(text).toContain('## What has been tried & outcomes');
    expect(text).toContain('UNIQUE_TRIED_TEXT');
    expect(text).toContain('## Decisions made & constraints');
    expect(text).toContain('UNIQUE_DECISION_TEXT');
    expect(text).toContain('## Relevant code');
    expect(text).toContain('UNIQUE_CODE_TEXT');
    expect(text).toContain('## Next steps');
    expect(text).toContain('UNIQUE_NEXT_TEXT');
    expect(text).toContain('## Latest request');
    expect(text).toContain('UNIQUE_LATEST_TEXT');

    expect(text).not.toContain('## Full conversation transcript');
    expect(text).not.toContain('UNIQUE_TRANSCRIPT_TEXT');
  });

  it('omits code or decisions heading and text when individually disabled', () => {
    const withoutCode = renderCapsule(FULL_SECTIONS, {
      ...DEFAULT_CAPSULE_OPTIONS,
      includeCode: false,
    });
    expect(withoutCode.text).not.toContain('## Relevant code');
    expect(withoutCode.text).not.toContain('UNIQUE_CODE_TEXT');
    expect(withoutCode.text).toContain('## Decisions made & constraints');
    expect(withoutCode.text).toContain('UNIQUE_DECISION_TEXT');

    const withoutDecisions = renderCapsule(FULL_SECTIONS, {
      ...DEFAULT_CAPSULE_OPTIONS,
      includeDecisions: false,
    });
    expect(withoutDecisions.text).not.toContain('## Decisions made & constraints');
    expect(withoutDecisions.text).not.toContain('UNIQUE_DECISION_TEXT');
    expect(withoutDecisions.text).toContain('## Relevant code');
    expect(withoutDecisions.text).toContain('UNIQUE_CODE_TEXT');
  });

  it('includes nonempty transcript when enabled and omits heading when transcript is empty', () => {
    const withTranscript = renderCapsule(FULL_SECTIONS, {
      ...DEFAULT_CAPSULE_OPTIONS,
      includeTranscript: true,
    });
    expect(withTranscript.text).toContain('## Full conversation transcript');
    expect(withTranscript.text).toContain('UNIQUE_TRANSCRIPT_TEXT');

    const emptyTranscript = renderCapsule(
      { ...FULL_SECTIONS, transcript: '' },
      { ...DEFAULT_CAPSULE_OPTIONS, includeTranscript: true },
    );
    expect(emptyTranscript.text).not.toContain('## Full conversation transcript');
  });

  it('uses fallback wording for empty enabled sections', () => {
    const emptySections: HandoffSections = {
      title: 'Empty Sections',
      providerName: 'ChatGPT',
      problem: 'Not detected.',
      tried: [],
      decisions: [],
      code: [],
      next: [],
      latest: '_None._',
      transcript: '',
    };

    const { text } = renderCapsule(emptySections);
    expect(text).toContain('Nothing captured.');
    expect(text).toContain('No explicit decisions detected.');
    expect(text).toContain('_No code captured._');
    expect(text).toContain('Continue from the latest request below.');
  });
});

describe('local transcript size limit (#148)', () => {
  it('preserves short transcripts and transcript content exactly at the limit', () => {
    const short = transcriptFor([{ role: 'user', text: 'Short transcript.' }]);
    expect(short).toBe('**USER**:\nShort transcript.');

    const label = '**ASSISTANT**:\n';
    const exact = transcriptFor([{ role: 'assistant', text: 'x'.repeat(TRANSCRIPT_LIMIT - label.length) }]);
    expect(exact).toHaveLength(TRANSCRIPT_LIMIT);
    expect(exact).not.toContain('omitted');
  });

  it('keeps the newest contiguous complete messages in chronological order', () => {
    const transcript = transcriptFor([
      { role: 'user', text: `oldest-${'a'.repeat(13_500)}` },
      { role: 'assistant', text: `middle-${'b'.repeat(13_500)}` },
      { role: 'user', text: `newest-${'c'.repeat(13_500)}` },
    ]);

    expect(transcript.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(transcript).toContain('omitted');
    expect(transcript).not.toContain('oldest-');
    expect(transcript).toContain('middle-');
    expect(transcript).toContain('newest-');
    expect(transcript.indexOf('middle-')).toBeLessThan(transcript.indexOf('newest-'));
  });

  it('does not skip an oversized message to include an older one', () => {
    const transcript = transcriptFor([
      { role: 'user', text: 'older message must remain omitted' },
      { role: 'assistant', text: 'x'.repeat(TRANSCRIPT_LIMIT) },
      { role: 'user', text: 'newest complete message' },
    ]);

    expect(transcript.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(transcript).toContain('newest complete message');
    expect(transcript).not.toContain('older message');
    expect(transcript).not.toContain('x'.repeat(20));
  });

  it('bounds an oversized newest assistant message without including older messages', () => {
    const transcript = transcriptFor([
      { role: 'user', text: 'older message that must not be re-included' },
      { role: 'assistant', text: 'z'.repeat(TRANSCRIPT_LIMIT + 1) },
    ]);

    expect(transcript.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(transcript.startsWith('_[Transcript content omitted')).toBe(true);
    expect(transcript).toContain('**ASSISTANT**:\n');
    expect(transcript).not.toContain('older message');
    expect(transcript).toContain('shortened');
  });

  it('does not split Unicode surrogate pairs at the truncation boundary', () => {
    const transcript = transcriptFor([
      { role: 'assistant', text: `🧪${'u'.repeat(39_845)}😀${'x'.repeat(200)}` },
    ]);

    expect(transcript.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(transcript).toContain('🧪');
    expect(transcript).not.toContain('😀');
    expect(hasUnpairedSurrogate(transcript)).toBe(false);
  });

  it('closes a fenced block when truncating the newest message', () => {
    const transcript = transcriptFor([
      { role: 'assistant', text: `\`\`\`ts\n${'x'.repeat(TRANSCRIPT_LIMIT)}\n\`\`\`` },
    ]);
    const message = transcript.split('---').at(-1) ?? '';
    const fences = message.match(/^```/gm) ?? [];

    expect(transcript.length).toBeLessThanOrEqual(TRANSCRIPT_LIMIT);
    expect(transcript).toContain('**ASSISTANT**:\n');
    expect(fences.length % 2).toBe(0);
    expect(transcript).toContain('x'.repeat(100));
    expect(transcript).toContain('[Newest message shortened');
  });
});
