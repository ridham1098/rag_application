import {
  BadGatewayException,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { type RetrievedChunk } from '../retrieval/dto/retriev.dto';
import {
  DEFAULT_LLM_MODEL,
  GenerationService,
  NO_CONTEXT_FALLBACK_ANSWER,
} from './generation.service';

function makeRetrievedChunk(
  overrides: Partial<RetrievedChunk> = {},
): RetrievedChunk {
  return {
    chunkId: '33333333-3333-4333-8333-333333333333',
    documentId: '11111111-1111-4111-8111-111111111111',
    chunkIndex: 0,
    pageNumber: 1,
    content: 'TypeORM integrates with PostgreSQL and pgvector.',
    embeddingModel: 'jina-embeddings-v3',
    metadata: { format: 'pdf' },
    filename: 'guide.pdf',
    mimeType: 'application/pdf',
    distance: 0.12,
    score: 0.88,
    citationNumber: 1,
    ...overrides,
  };
}

describe('GenerationService', () => {
  let service: GenerationService;
  let configValues: Record<string, string | undefined>;
  let fetchSpy: jest.SpyInstance;

  beforeEach(async () => {
    configValues = {
      LLM_API_KEY: 'test-llm-key',
    };

    const configService = {
      get: jest.fn((key: string) => configValues[key]),
    };

    fetchSpy = jest.spyOn(globalThis, 'fetch');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GenerationService,
        {
          provide: ConfigService,
          useValue: configService,
        },
      ],
    }).compile();

    service = module.get<GenerationService>(GenerationService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('input validation', () => {
    it('throws BadRequestException when query is empty', async () => {
      await expect(
        service.generateAnswer({ query: '   ', chunks: [] }),
      ).rejects.toThrow(BadRequestException);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when temperature or maxTokens is invalid', async () => {
      const chunks = [makeRetrievedChunk()];

      await expect(
        service.generateAnswer({
          query: 'What is pgvector?',
          chunks,
          temperature: 2.5,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.generateAnswer({
          query: 'What is pgvector?',
          chunks,
          maxTokens: 0,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('generateAnswer', () => {
    it('returns fallback answer without calling LLM when chunks are empty', async () => {
      const result = await service.generateAnswer({
        query: 'What is pgvector?',
        chunks: [],
      });

      expect(result).toEqual({
        answer: NO_CONTEXT_FALLBACK_ANSWER,
        model: DEFAULT_LLM_MODEL,
        citations: [],
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('sends context chunks and history to LLM API and returns answer with citations', async () => {
      const chunk = makeRetrievedChunk();

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [
              {
                message: {
                  content: '  TypeORM works with PostgreSQL and pgvector [1].  ',
                },
              },
            ],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 15,
              total_tokens: 135,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const result = await service.generateAnswer({
        query: 'Does TypeORM support pgvector?',
        chunks: [chunk],
        history: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello! Ask me about your docs.' },
        ],
        maxTokens: 300,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-llm-key',
      });

      expect(typeof init.body).toBe('string');
      const body = JSON.parse(init.body as string) as {
        model: string;
        temperature: number;
        max_tokens: number;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe(DEFAULT_LLM_MODEL);
      expect(body.temperature).toBe(0.2);
      expect(body.max_tokens).toBe(300);
      expect(body.messages).toHaveLength(4);
      expect(body.messages[1]).toEqual({ role: 'user', content: 'Hi' });
      expect(body.messages[3].content).toContain('[1] Source: guide.pdf (page 1)');
      expect(body.messages[3].content).toContain(
        'TypeORM integrates with PostgreSQL and pgvector.',
      );

      expect(result).toEqual({
        answer: 'TypeORM works with PostgreSQL and pgvector [1].',
        model: 'gpt-4o-mini',
        citations: [
          {
            citationNumber: 1,
            chunkId: chunk.chunkId,
            documentId: chunk.documentId,
            filename: chunk.filename,
            pageNumber: 1,
            score: 0.88,
          },
        ],
        usage: {
          promptTokens: 120,
          completionTokens: 15,
          totalTokens: 135,
        },
      });
    });

    it('throws InternalServerErrorException when no LLM API key is configured', async () => {
      configValues.LLM_API_KEY = undefined;

      await expect(
        service.generateAnswer({
          query: 'What is RAG?',
          chunks: [makeRetrievedChunk()],
        }),
      ).rejects.toThrow(InternalServerErrorException);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('throws BadGatewayException when LLM API returns an HTTP error or empty answer', async () => {
      const chunks = [makeRetrievedChunk()];

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: 'Invalid API key' } }),
          { status: 401 },
        ),
      );

      await expect(
        service.generateAnswer({ query: 'What is RAG?', chunks }),
      ).rejects.toThrow(BadGatewayException);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: '   ' } }] }),
          { status: 200 },
        ),
      );

      await expect(
        service.generateAnswer({ query: 'What is RAG?', chunks }),
      ).rejects.toThrow(BadGatewayException);
    });
  });
});
