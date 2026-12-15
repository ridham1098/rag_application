
import {
  BadGatewayException,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { type RetrievedChunk } from '../retrieval/dto/retriev.dto';
import { RetrievalService } from '../retrieval/retrieval.service';
import {
  DEFAULT_GENERATION_TEMPERATURE,
  DEFAULT_GROQ_MODEL,
  GenerationService,
  MAX_CONTEXT_CHARS,
  NO_RELEVANT_CHUNKS_ANSWER,
} from './generation.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

function makeRetrievedChunk(
  overrides: Partial<RetrievedChunk> = {},
): RetrievedChunk {
  return {
    chunkId: '33333333-3333-4333-8333-333333333333',
    documentId: DOC_ID,
    chunkIndex: 0,
    pageNumber: 1,
    content: 'TypeORM integrates with PostgreSQL and pgvector.',
    embeddingModel: 'jina-embeddings-v3',
    metadata: { format: 'pdf' },
    filename: 'guide.pdf',
    mimeType: 'application/pdf',
    distance: 0.12,
    score: 0.88,
    keywordScore: 0.4,
    rrfScore: 0.032,
    citationNumber: 1,
    ...overrides,
  };
}

describe('GenerationService', () => {
  let service: GenerationService;

  let retrievalService: {
    retrieve: jest.Mock;
  };

  let configValues: Record<string, string | undefined>;
  let completionsCreateMock: jest.Mock;

  beforeEach(async () => {
    configValues = {
      GROQ_API_KEY: 'test-groq-key',
    };

    retrievalService = {
      retrieve: jest.fn().mockResolvedValue({
        query: 'What is pgvector?',
        topK: 5,
        totalFound: 0,
        chunks: [],
      }),
    };

    const configService = {
      get: jest.fn((key: string) => configValues[key]),
    };

    const module: TestingModule =
      await Test.createTestingModule({
        providers: [
          GenerationService,
          {
            provide: ConfigService,
            useValue: configService,
          },
          {
            provide: RetrievalService,
            useValue: retrievalService,
          },
        ],
      }).compile();

    service = module.get<GenerationService>(GenerationService);

    completionsCreateMock = jest.fn();

    (
      service as unknown as {
        groq: {
          chat: {
            completions: {
              create: jest.Mock;
            };
          };
        };
      }
    ).groq = {
      chat: {
        completions: {
          create: completionsCreateMock,
        },
      },
    };
  });

  describe('input validation and error propagation', () => {
    it('throws BadRequestException when query is empty or temperature is invalid', async () => {
      await expect(
        service.generateAnswer({
          query: '   ',
          userId: USER_ID,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: USER_ID,
          temperature: 2.5,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(retrievalService.retrieve).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when userId is missing', async () => {
      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: '',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(retrievalService.retrieve).not.toHaveBeenCalled();
    });

    it('propagates HttpException from RetrievalService instead of wrapping as 500', async () => {
      retrievalService.retrieve.mockRejectedValueOnce(
        new NotFoundException('Completed document not found.'),
      );

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: USER_ID,
          documentId: DOC_ID,
        }),
      ).rejects.toThrow(NotFoundException);

      expect(retrievalService.retrieve).toHaveBeenCalledWith({
        query: 'What is RAG?',
        topK: 5,
        documentId: DOC_ID,
        minScore: undefined,
      });
    });
  });

  describe('generateAnswer', () => {
    it('returns fallback answer without calling Groq when no chunks are retrieved', async () => {
      const result = await service.generateAnswer({
        query: 'What is pgvector?',
        userId: USER_ID,
      });

      expect(result).toEqual({
        query: 'What is pgvector?',
        answer: NO_RELEVANT_CHUNKS_ANSWER,
        model: DEFAULT_GROQ_MODEL,
        sources: [],
      });

      expect(retrievalService.retrieve).toHaveBeenCalledWith({
        query: 'What is pgvector?',
        topK: 5,
        documentId: undefined,
        minScore: undefined,
      });

      expect(completionsCreateMock).not.toHaveBeenCalled();
    });

    it('throws InternalServerErrorException when Groq client is unavailable and chunks exist', async () => {
      (service as unknown as { groq: null }).groq = null;

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'What is RAG?',
        topK: 5,
        totalFound: 1,
        chunks: [makeRetrievedChunk()],
      });

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: USER_ID,
        }),
      ).rejects.toThrow(InternalServerErrorException);
    });

    it('passes context and temperature to Groq and returns answer with sources', async () => {
      const chunk = makeRetrievedChunk();

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Does TypeORM support pgvector?',
        topK: 3,
        totalFound: 1,
        chunks: [chunk],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content:
                '  Yes, TypeORM integrates with PostgreSQL and pgvector [1].  ',
            },
          },
        ],
        usage: {
          prompt_tokens: 110,
          completion_tokens: 12,
          total_tokens: 122,
        },
      });

      const result = await service.generateAnswer({
        query: 'Does TypeORM support pgvector?',
        userId: USER_ID,
        topK: 3,
        documentId: DOC_ID,
        minScore: 0.5,
      });

      expect(retrievalService.retrieve).toHaveBeenCalledWith({
        query: 'Does TypeORM support pgvector?',
        topK: 3,
        documentId: DOC_ID,
        minScore: 0.5,
      });

      expect(completionsCreateMock).toHaveBeenCalledTimes(1);

      const callArgs = completionsCreateMock.mock.calls[0][0] as {
        model: string;
        temperature: number;
        messages: Array<{
          role: string;
          content: string;
        }>;
      };

      expect(callArgs.model).toBe(DEFAULT_GROQ_MODEL);

      expect(callArgs.temperature).toBe(
        DEFAULT_GENERATION_TEMPERATURE,
      );

      expect(callArgs.messages[1].content).toContain(
        '[1]\nFilename: guide.pdf\nPage: 1',
      );

      expect(callArgs.messages[1].content).toContain(
        'TypeORM integrates with PostgreSQL and pgvector.',
      );

      expect(result).toEqual({
        query: 'Does TypeORM support pgvector?',
        answer:
          'Yes, TypeORM integrates with PostgreSQL and pgvector [1].',
        model: DEFAULT_GROQ_MODEL,
        sources: [
          {
            citationNumber: 1,
            chunkId: chunk.chunkId,
            documentId: DOC_ID,
            filename: 'guide.pdf',
            content: chunk.content,
            score: 0.88,
            keywordScore: 0.4,
            rrfScore: 0.032,
            pageNumber: 1,
          },
        ],
        usage: {
          promptTokens: 110,
          completionTokens: 12,
          totalTokens: 122,
        },
      });
    });

    it('removes invalid citation numbers from the generated answer', async () => {
      const chunk1 = makeRetrievedChunk({
        citationNumber: 1,
      });

      const chunk2 = makeRetrievedChunk({
        chunkId: '44444444-4444-4444-8444-444444444444',
        citationNumber: 2,
        chunkIndex: 1,
        content: 'PostgreSQL supports extensions.',
      });

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Explain PostgreSQL and pgvector.',
        topK: 2,
        totalFound: 2,
        chunks: [chunk1, chunk2],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content:
                'PostgreSQL supports pgvector [1]. It supports extensions [2]. Extra claim [6].',
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'Explain PostgreSQL and pgvector.',
        userId: USER_ID,
        topK: 2,
      });

      expect(result.answer).toBe(
        'PostgreSQL supports pgvector [1]. It supports extensions [2]. Extra claim .',
      );

      expect(result.sources).toHaveLength(2);
    });

    it('preserves valid citations and removes all unknown citations', async () => {
      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Explain pgvector.',
        topK: 1,
        totalFound: 1,
        chunks: [makeRetrievedChunk()],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: 'Answer [1]. Invalid [2]. Another invalid [99].',
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'Explain pgvector.',
        userId: USER_ID,
      });

      expect(result.answer).toBe(
        'Answer [1]. Invalid . Another invalid .',
      );
    });

    it('skips extra chunks when total context exceeds MAX_CONTEXT_CHARS', async () => {
      const largeContent = 'A'.repeat(
        MAX_CONTEXT_CHARS - 200,
      );

      const chunk1 = makeRetrievedChunk({
        citationNumber: 1,
        content: largeContent,
      });

      const chunk2 = makeRetrievedChunk({
        chunkId: '44444444-4444-4444-8444-444444444444',
        citationNumber: 2,
        chunkIndex: 1,
        content: 'B'.repeat(1000),
      });

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Summarize',
        topK: 2,
        totalFound: 2,
        chunks: [chunk1, chunk2],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: 'Summary [1]. Invalid source [2].',
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'Summarize',
        userId: USER_ID,
        topK: 2,
      });

      expect(result.sources).toHaveLength(1);
      expect(result.sources[0].citationNumber).toBe(1);

      expect(result.answer).toBe(
        'Summary [1]. Invalid source .',
      );
    });

    it('throws BadGatewayException when Groq fails or returns empty content', async () => {
      retrievalService.retrieve.mockResolvedValue({
        query: 'What is RAG?',
        topK: 5,
        totalFound: 1,
        chunks: [makeRetrievedChunk()],
      });

      completionsCreateMock.mockRejectedValueOnce(
        new Error('Rate limit'),
      );

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: USER_ID,
        }),
      ).rejects.toThrow(BadGatewayException);

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: '   ',
            },
          },
        ],
      });

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          userId: USER_ID,
        }),
      ).rejects.toThrow(BadGatewayException);
    });

    it('returns only cited sources and remaps citation numbers sequentially', async () => {
      const chunk1 = makeRetrievedChunk({
        chunkId: '11111111-1111-4111-8111-111111111111',
        citationNumber: 1,
        content: 'Unused chunk content.',
      });
      const chunk2 = makeRetrievedChunk({
        chunkId: '22222222-2222-4222-8222-222222222222',
        citationNumber: 2,
        content: 'Second chunk cited first.',
      });
      const chunk3 = makeRetrievedChunk({
        chunkId: '33333333-3333-4333-8333-333333333333',
        citationNumber: 3,
        content: 'Third chunk cited second.',
      });

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Explain citations',
        topK: 3,
        totalFound: 3,
        chunks: [chunk1, chunk2, chunk3],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: 'First point [3]. Second point [2]. Repeat [3].',
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'Explain citations',
        userId: USER_ID,
        topK: 3,
      });

      expect(result.answer).toBe('First point [1]. Second point [2]. Repeat [1].');
      expect(result.sources).toHaveLength(2);
      expect(result.sources[0]).toMatchObject({
        citationNumber: 1,
        chunkId: chunk3.chunkId,
      });
      expect(result.sources[1]).toMatchObject({
        citationNumber: 2,
        chunkId: chunk2.chunkId,
      });
    });

    it('returns no sources and strips citations when answer is not found in documents', async () => {
      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'What is the CEO salary?',
        topK: 2,
        totalFound: 1,
        chunks: [makeRetrievedChunk()],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: "I'm sorry, but I don't have that information. [1]",
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'What is the CEO salary?',
        userId: USER_ID,
      });

      expect(result.answer).toBe("I'm sorry, but I don't have that information.");
      expect(result.sources).toEqual([]);
    });

    it('expands grouped citations like [1, 2] into separate [1] [2] citations', async () => {
      const chunk1 = makeRetrievedChunk({
        chunkId: '11111111-1111-4111-8111-111111111111',
        citationNumber: 1,
        content: 'First chunk.',
      });
      const chunk2 = makeRetrievedChunk({
        chunkId: '22222222-2222-4222-8222-222222222222',
        citationNumber: 2,
        content: 'Second chunk.',
      });

      retrievalService.retrieve.mockResolvedValueOnce({
        query: 'Explain both',
        topK: 2,
        totalFound: 2,
        chunks: [chunk1, chunk2],
      });

      completionsCreateMock.mockResolvedValueOnce({
        choices: [
          {
            message: {
              content: 'Combined fact [1, 2].',
            },
          },
        ],
      });

      const result = await service.generateAnswer({
        query: 'Explain both',
        userId: USER_ID,
        topK: 2,
      });

      expect(result.answer).toBe('Combined fact [1] [2].');
      expect(result.sources).toHaveLength(2);
      expect(result.sources[0].citationNumber).toBe(1);
      expect(result.sources[1].citationNumber).toBe(2);
    });
  });
});
