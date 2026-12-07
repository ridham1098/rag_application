import { BadRequestException, Injectable } from '@nestjs/common';

export const DEFAULT_CHUNK_SIZE = 1000;
export const DEFAULT_CHUNK_OVERLAP = 200;

export type ChunkUnit = 'characters';

export interface ChunkingOptions {
  /** Maximum size per chunk in `unit` (defaults to 1000 characters). */
  chunkSize?: number;
  /** Overlap between consecutive chunks in `unit` (defaults to 200 characters). */
  chunkOverlap?: number;
  /** v1 uses character-based chunking; token-based chunking can extend this later. */
  unit?: ChunkUnit;
  metadata?: Record<string, unknown>;
}

export interface PageTextInput {
  pageNumber: number;
  text: string;
}

export interface GeneratedChunk {
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  metadata: Record<string, unknown>;
}

@Injectable()
export class ChunkingService {
  /**
   * Splits plain text into overlapping chunks while preferring natural
   * paragraph, line, sentence, or word boundaries.
   */
  chunkText(
    text: string,
    options: ChunkingOptions = {},
    pageNumber: number | null = null,
    startingIndex = 0,
  ): GeneratedChunk[] {
    const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const chunkOverlap = options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;
    const chunkUnit = options.unit ?? 'characters';

    this.validateOptions(chunkSize, chunkOverlap);

    const trimmed = text.trim();
    if (!trimmed) {
      return [];
    }

    const chunks: GeneratedChunk[] = [];
    let start = 0;
    let chunkIndex = startingIndex;

    while (start < trimmed.length) {
      const maxEnd = Math.min(start + chunkSize, trimmed.length);
      const end =
        maxEnd === trimmed.length
          ? trimmed.length
          : this.findSplitPoint(trimmed, start, maxEnd, chunkSize);

      const content = trimmed.slice(start, end).trim();
      if (content.length > 0) {
        chunks.push({
          chunkIndex,
          pageNumber,
          content,
          metadata: {
            ...options.metadata,
            chunkUnit,
            charStart: start,
            charEnd: end,
            characterCount: content.length,
          },
        });
        chunkIndex += 1;
      }

      if (end >= trimmed.length) {
        break;
      }

      start = this.findOverlapStart(trimmed, start, end, chunkOverlap);
    }

    return chunks;
  }

  /**
   * Splits page-segmented text (such as PDF pages) into chunks while
   * preserving sequential chunk indices and each chunk's source page number.
   */
  chunkPages(
    pages: readonly PageTextInput[],
    options: ChunkingOptions = {},
  ): GeneratedChunk[] {
    const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const chunkOverlap = options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;
    this.validateOptions(chunkSize, chunkOverlap);

    const allChunks: GeneratedChunk[] = [];
    let nextIndex = 0;

    for (const page of pages) {
      const pageChunks = this.chunkText(
        page.text,
        options,
        page.pageNumber,
        nextIndex,
      );
      allChunks.push(...pageChunks);
      nextIndex += pageChunks.length;
    }

    return allChunks;
  }

  private validateOptions(chunkSize: number, chunkOverlap: number): void {
    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new BadRequestException(
        'chunkSize must be a positive integer.',
      );
    }
    if (
      !Number.isInteger(chunkOverlap) ||
      chunkOverlap < 0 ||
      chunkOverlap >= chunkSize
    ) {
      throw new BadRequestException(
        'chunkOverlap must be a non-negative integer smaller than chunkSize.',
      );
    }
  }

  private findOverlapStart(
    text: string,
    previousStart: number,
    end: number,
    chunkOverlap: number,
  ): number {
    if (chunkOverlap === 0) {
      let next = end;
      while (next < text.length && /\s/.test(text[next])) {
        next += 1;
      }
      return next > previousStart ? next : previousStart + 1;
    }

    const rawStart = Math.max(previousStart + 1, end - chunkOverlap);
    let candidate = rawStart;

    if (candidate > 0 && !/\s/.test(text[candidate - 1])) {
      let wordEnd = candidate;
      while (wordEnd < end && !/\s/.test(text[wordEnd])) {
        wordEnd += 1;
      }
      if (wordEnd < end) {
        candidate = wordEnd;
      }
    }

    while (candidate < end && /\s/.test(text[candidate])) {
      candidate += 1;
    }

    return candidate > previousStart && candidate < end ? candidate : rawStart;
  }

  private findSplitPoint(
    text: string,
    start: number,
    maxEnd: number,
    chunkSize: number,
  ): number {
    const minBreak = start + Math.floor(chunkSize * 0.5);
    const window = text.slice(start, maxEnd);

    const paragraphIdx = window.lastIndexOf('\n\n');
    if (paragraphIdx !== -1 && start + paragraphIdx >= minBreak) {
      return start + paragraphIdx;
    }

    const lineIdx = window.lastIndexOf('\n');
    if (lineIdx !== -1 && start + lineIdx >= minBreak) {
      return start + lineIdx;
    }

    const sentenceEnd = this.findLastSentenceBreak(window);
    if (sentenceEnd !== -1 && start + sentenceEnd >= minBreak) {
      return start + sentenceEnd;
    }

    for (let i = maxEnd - 1; i >= minBreak; i -= 1) {
      if (/\s/.test(text[i])) {
        return i;
      }
    }

    return maxEnd;
  }

  private findLastSentenceBreak(window: string): number {
    const matches = [...window.matchAll(/[.!?](?=\s)/g)];
    if (matches.length === 0) {
      return -1;
    }
    const last = matches[matches.length - 1];
    return last.index !== undefined ? last.index + 1 : -1;
  }
}
