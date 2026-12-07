import { BadRequestException } from '@nestjs/common';
import { ChunkingService } from './chunking.service';

describe('ChunkingService', () => {
  let service: ChunkingService;

  beforeEach(() => {
    service = new ChunkingService();
  });

  it('returns an empty array for blank text', () => {
    expect(service.chunkText('   \n\t  ')).toEqual([]);
  });

  it('returns a single chunk when text fits within chunkSize', () => {
    const chunks = service.chunkText('Short document text.', {
      chunkSize: 100,
      chunkOverlap: 20,
      metadata: { format: 'txt' },
    });

    expect(chunks).toEqual([
      {
        chunkIndex: 0,
        pageNumber: null,
        content: 'Short document text.',
        metadata: {
          format: 'txt',
          chunkUnit: 'characters',
          charStart: 0,
          charEnd: 20,
          characterCount: 20,
        },
      },
    ]);
  });

  it('splits long text into overlapping chunks with sequential indices', () => {
    const text =
      'First sentence introduces the topic. Second sentence adds detail. Third sentence explains more. Fourth sentence wraps up.';

    const chunks = service.chunkText(text, {
      chunkSize: 55,
      chunkOverlap: 15,
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(
      chunks.map((_, idx) => idx),
    );
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(55);
      expect(chunk.pageNumber).toBeNull();
    }
    expect(chunks[chunks.length - 1].content).toContain('wraps up.');
  });

  it('aligns overlap start to word boundaries so chunks do not start mid-word', () => {
    const text =
      'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron.';

    const chunks = service.chunkText(text, {
      chunkSize: 40,
      chunkOverlap: 14,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      const charStart = chunk.metadata.charStart as number;
      if (charStart > 0) {
        expect(/\s/.test(text[charStart - 1])).toBe(true);
      }
    }
  });

  it('splits unbroken tokens without infinite loops', () => {
    const token = 'a'.repeat(25);
    const chunks = service.chunkText(token, {
      chunkSize: 10,
      chunkOverlap: 2,
    });

    expect(chunks).toHaveLength(3);
    expect(chunks[0].content).toBe('a'.repeat(10));
    expect(chunks[1].content).toBe('a'.repeat(10));
    expect(chunks[2].content).toBe('a'.repeat(9));
  });

  it('preserves page numbers and continuous chunk indices across pages', () => {
    const chunks = service.chunkPages(
      [
        { pageNumber: 1, text: 'Page one text is here.' },
        { pageNumber: 2, text: 'Page two first part. Page two second part.' },
      ],
      { chunkSize: 25, chunkOverlap: 5 },
    );

    expect(chunks[0].pageNumber).toBe(1);
    expect(chunks[0].chunkIndex).toBe(0);
    expect(chunks.slice(1).every((c) => c.pageNumber === 2)).toBe(true);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(
      chunks.map((_, idx) => idx),
    );
  });

  it('throws BadRequestException on invalid chunkSize or chunkOverlap', () => {
    expect(() =>
      service.chunkText('hello', { chunkSize: 0, chunkOverlap: 0 }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.chunkText('hello', { chunkSize: 100, chunkOverlap: 100 }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.chunkText('hello', { chunkSize: 100, chunkOverlap: -1 }),
    ).toThrow(BadRequestException);
  });
});
