import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { inferCapabilities, LONG_CONTEXT_CHARS } from '../src/pipeline/capability';

const userText = (text: string): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text }] }],
});

describe('inferCapabilities', () => {
  describe('bare call', () => {
    it('returns all-false for plain prompt with no tools, no responseFormat, no images', () => {
      expect(inferCapabilities(userText('hello'))).toEqual({
        tools: false,
        json: false,
        vision: false,
        longContext: false,
      });
    });
  });

  describe('tools', () => {
    it('returns tools=false for undefined tools', () => {
      const opts: LanguageModelV4CallOptions = { ...userText('hi') };
      expect(inferCapabilities(opts).tools).toBe(false);
    });

    it('returns tools=false for empty tools array (equivalent to undefined per DESIGN.md§108)', () => {
      const opts: LanguageModelV4CallOptions = { ...userText('hi'), tools: [] };
      expect(inferCapabilities(opts).tools).toBe(false);
    });

    it('returns tools=true for non-empty tools array', () => {
      const opts: LanguageModelV4CallOptions = {
        ...userText('hi'),
        tools: [{ type: 'function', name: 'noop', inputSchema: { type: 'object' } }],
      };
      expect(inferCapabilities(opts).tools).toBe(true);
    });
  });

  describe('json (structured-output)', () => {
    it('returns json=false for missing responseFormat', () => {
      expect(inferCapabilities(userText('hi')).json).toBe(false);
    });

    it("returns json=false for responseFormat type 'text'", () => {
      const opts: LanguageModelV4CallOptions = { ...userText('hi'), responseFormat: { type: 'text' } };
      expect(inferCapabilities(opts).json).toBe(false);
    });

    it("returns json=true for responseFormat type 'json'", () => {
      const opts: LanguageModelV4CallOptions = { ...userText('hi'), responseFormat: { type: 'json' } };
      expect(inferCapabilities(opts).json).toBe(true);
    });
  });

  describe('vision', () => {
    it('returns vision=true for image file part on user message', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe' },
              { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array(0) } },
            ],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(true);
    });

    it("returns vision=true for image media wildcard 'image/*'", () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [{ type: 'file', mediaType: 'image/*', data: { type: 'data', data: new Uint8Array(0) } }],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(true);
    });

    it("returns vision=true for the V4 top-level media type 'image' (ai@7 default for image parts)", () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [{ type: 'file', mediaType: 'image', data: { type: 'data', data: new Uint8Array(0) } }],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(true);
    });

    it("returns vision=false for a media type that only starts with the letters 'image' (e.g. 'imagery/x')", () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [{ type: 'file', mediaType: 'imagery/x', data: { type: 'data', data: new Uint8Array(0) } }],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(false);
    });

    it('returns vision=false for non-image file part (e.g. PDF)', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'extract' },
              { type: 'file', mediaType: 'application/pdf', data: { type: 'data', data: new Uint8Array(0) } },
            ],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(false);
    });

    it('returns vision=true for image file on assistant message', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'assistant',
            content: [{ type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: new Uint8Array(0) } }],
          },
        ],
      };
      expect(inferCapabilities(opts).vision).toBe(true);
    });
  });

  describe('longContext', () => {
    it('returns longContext=false at exactly LONG_CONTEXT_CHARS (strict >)', () => {
      expect(inferCapabilities(userText('a'.repeat(LONG_CONTEXT_CHARS))).longContext).toBe(false);
    });

    it('returns longContext=false just below threshold', () => {
      expect(inferCapabilities(userText('a'.repeat(LONG_CONTEXT_CHARS - 1))).longContext).toBe(false);
    });

    it('returns longContext=true just above threshold', () => {
      expect(inferCapabilities(userText('a'.repeat(LONG_CONTEXT_CHARS + 1))).longContext).toBe(true);
    });

    it('counts system role string content', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          { role: 'system', content: 'a'.repeat(LONG_CONTEXT_CHARS + 1) },
          { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ],
      };
      expect(inferCapabilities(opts).longContext).toBe(true);
    });

    it('sums text parts across messages', () => {
      const half = LONG_CONTEXT_CHARS / 2;
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          { role: 'user', content: [{ type: 'text', text: 'a'.repeat(half) }] },
          { role: 'assistant', content: [{ type: 'text', text: 'b'.repeat(half + 2) }] },
        ],
      };
      expect(inferCapabilities(opts).longContext).toBe(true);
    });

    it('does not count file part data toward char total', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'short' },
              {
                type: 'file',
                mediaType: 'image/png',
                data: { type: 'data', data: new Uint8Array(LONG_CONTEXT_CHARS + 1000) },
              },
            ],
          },
        ],
      };
      expect(inferCapabilities(opts).longContext).toBe(false);
    });
  });

  describe('combined', () => {
    it('returns all-true when call needs every capability', () => {
      const opts: LanguageModelV4CallOptions = {
        prompt: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'a'.repeat(LONG_CONTEXT_CHARS + 1) },
              { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array(0) } },
            ],
          },
        ],
        tools: [{ type: 'function', name: 'noop', inputSchema: { type: 'object' } }],
        responseFormat: { type: 'json' },
      };
      expect(inferCapabilities(opts)).toEqual({
        tools: true,
        json: true,
        vision: true,
        longContext: true,
      });
    });
  });
});
