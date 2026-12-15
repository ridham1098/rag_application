
import {
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { type Repository } from 'typeorm';
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingService,
} from '../embedding/embedding.service';
import { Chunk, Document, DocumentStatus } from '../entities';
import { DEFAULT_TOP_K, RetrievalService } from './retrieval.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CHUNK_ID_1 = '33333333-3333-4333-8333-333333333333';
const CHUNK_ID_2 = '44444444-4444-4444-8444-444444444444';

function makeVector(seed = 1, length = EMBEDDING_DIMENSIONS): number[] {
  return Array.from({ length }, (_, idx) =>
    Number(((seed + idx) * 0.0001).toFixed(6)),
  );
}

describe('RetrievalService', () => {
  let service: RetrievalService;

  let chunkRepository: {
    query: jest.Mock;
  };

  let documentRepository: {
    findOne: jest.Mock;
  };

  let embeddingService: {
    embedText: jest.Mock;
  };

  beforeEach(async () => {
    chunkRepository = {
      query: jest.fn().mockResolvedValue([]),
    };

    documentRepository = {
      findOne: jest.fn().mockResolvedValue(
        Object.assign(new Document(), {
          id: DOC_ID,
          filename: 'manual.pdf',
          status: DocumentStatus.COMPLETED,
        }),
      ),
    };

    embeddingService = {
      embedText: jest.fn().mockResolvedValue(makeVector(1)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RetrievalService,
        {
          provide: getRepositoryToken(Chunk),
          useValue: chunkRepository,
        },
        {
          provide: getRepositoryToken(Document),
          useValue: documentRepository,
        },
        {
          provide: EmbeddingService,
          useValue: embeddingService,
        },
      ],
    }).compile();

    service = module.get<RetrievalService>(RetrievalService);
  });

  describe('input validation', () => {
    it('throws UnauthorizedException when userId is missing', async () => {
      await expect(
        service.retrieve({ query: 'What is RAG?' }, ''),
      ).rejects.toThrow(UnauthorizedException);
      expect(embeddingService.embedText).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when query is empty or missing', async () => {
      await expect(
        service.retrieve({ query: '   ' }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(service.retrieve({ query: '' }, USER_ID)).rejects.toThrow(
        BadRequestException,
      );

      expect(embeddingService.embedText).not.toHaveBeenCalled();
    });

    it('throws BadRequestException for invalid topK, documentId, or minScore', async () => {
      await expect(
        service.retrieve({ query: 'test', topK: 0 }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.retrieve({ query: 'test', topK: 51 }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.retrieve({ query: 'test', topK: 1.5 }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.retrieve({ query: 'test', documentId: 'bad-uuid' }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.retrieve({ query: 'test', minScore: 1.5 }, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.retrieve({ query: 'test', minScore: -1.5 }, USER_ID),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when completed document does not exist', async () => {
      documentRepository.findOne.mockResolvedValueOnce(null);

      await expect(
        service.retrieve(
          {
            query: 'what is rag?',
            documentId: DOC_ID,
          },
          USER_ID,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(embeddingService.embedText).not.toHaveBeenCalled();
    });
  });

  describe('retrieve', () => {
    it('embeds query and retrieves completed document chunks with default topK', async () => {
      const vector = makeVector(2);

      embeddingService.embedText.mockResolvedValueOnce(vector);

      chunkRepository.query.mockResolvedValueOnce([
        {
          chunkId: CHUNK_ID_1,
          documentId: DOC_ID,
          chunkIndex: 0,
          pageNumber: 1,
          content: 'RAG stands for Retrieval-Augmented Generation.',
          embeddingModel: 'jina-embeddings-v3',
          metadata: { format: 'pdf' },
          filename: 'manual.pdf',
          mimeType: 'application/pdf',
          distance: '0.125',
          score: '0.875',
          keywordScore: '0.45',
          rrfScore: '0.032787',
        },
        {
          chunkId: CHUNK_ID_2,
          documentId: DOC_ID,
          chunkIndex: 2,
          pageNumber: null,
          content: 'Vector similarity uses cosine distance.',
          embeddingModel: 'jina-embeddings-v3',
          metadata: null,
          filename: 'manual.pdf',
          mimeType: 'application/pdf',
          distance: 0.25,
          score: 0.75,
          keywordScore: 0,
          rrfScore: 0.016129,
        },
      ]);

      const result = await service.retrieve(
        {
          query: '  What is RAG?  ',
        },
        USER_ID,
      );

      expect(embeddingService.embedText).toHaveBeenCalledWith('What is RAG?');

      expect(chunkRepository.query).toHaveBeenCalledTimes(1);

      const [sql, params] = chunkRepository.query.mock.calls[0] as [
        string,
        Array<string | number>,
      ];

      expect(sql).toContain('c.embedding <=> $1::vector');
      expect(sql).toContain('c.embedding IS NOT NULL');
      expect(sql).toContain('d.user_id = $4');
      expect(sql).toContain('plainto_tsquery');
      expect(params).toEqual([
        `[${vector.join(',')}]`,
        DocumentStatus.COMPLETED,
        'What is RAG?',
        USER_ID,
        20,
        DEFAULT_TOP_K,
      ]);

      expect(result).toEqual({
        query: 'What is RAG?',
        topK: DEFAULT_TOP_K,
        totalFound: 2,
        chunks: [
          {
            chunkId: CHUNK_ID_1,
            documentId: DOC_ID,
            chunkIndex: 0,
            pageNumber: 1,
            content: 'RAG stands for Retrieval-Augmented Generation.',
            embeddingModel: 'jina-embeddings-v3',
            metadata: { format: 'pdf' },
            filename: 'manual.pdf',
            mimeType: 'application/pdf',
            distance: 0.125,
            score: 0.875,
            keywordScore: 0.45,
            rrfScore: 0.032787,
            citationNumber: 1,
          },
          {
            chunkId: CHUNK_ID_2,
            documentId: DOC_ID,
            chunkIndex: 2,
            pageNumber: null,
            content: 'Vector similarity uses cosine distance.',
            embeddingModel: 'jina-embeddings-v3',
            metadata: {},
            filename: 'manual.pdf',
            mimeType: 'application/pdf',
            distance: 0.25,
            score: 0.75,
            keywordScore: 0,
            rrfScore: 0.016129,
            citationNumber: 2,
          },
        ],
      });
    });

    it('applies documentId, minScore, and custom topK filters', async () => {
      const vector = makeVector(3);

      embeddingService.embedText.mockResolvedValueOnce(vector);
      chunkRepository.query.mockResolvedValueOnce([]);

      const result = await service.retrieve(
        {
          query: 'pgvector index',
          topK: 8,
          documentId: DOC_ID,
          minScore: 0.5,
        },
        USER_ID,
      );

      const [sql, params] = chunkRepository.query.mock.calls[0] as [
        string,
        Array<string | number>,
      ];

      expect(sql).toContain('d.user_id = $4');
      expect(sql).toContain('c.document_id = $5');
      expect(sql).toContain(
        '(1 - (c.embedding <=> $1::vector)) >= $6',
      );
      expect(sql).toContain('LIMIT $8');

      expect(params).toEqual([
        `[${vector.join(',')}]`,
        DocumentStatus.COMPLETED,
        'pgvector index',
        USER_ID,
        DOC_ID,
        0.5,
        32,
        8,
      ]);

      expect(result.totalFound).toBe(0);
      expect(result.chunks).toEqual([]);
    });

    it('throws InternalServerErrorException when query embedding dimensionality mismatches', async () => {
      embeddingService.embedText.mockResolvedValueOnce(makeVector(1, 512));

      await expect(
        service.retrieve({ query: 'dimension check' }, USER_ID),
      ).rejects.toThrow(InternalServerErrorException);

      expect(chunkRepository.query).not.toHaveBeenCalled();
    });

    it('reranks candidate chunks using Jina Reranker when JINA_API_KEY is configured', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: [
              { index: 1, relevance_score: 0.94 },
              { index: 0, relevance_score: 0.31 },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      try {
        const moduleWithConfig: TestingModule = await Test.createTestingModule({
          providers: [
            RetrievalService,
            {
              provide: getRepositoryToken(Chunk),
              useValue: chunkRepository,
            },
            {
              provide: getRepositoryToken(Document),
              useValue: documentRepository,
            },
            {
              provide: EmbeddingService,
              useValue: embeddingService,
            },
            {
              provide: ConfigService,
              useValue: {
                get: (key: string) =>
                  key === 'JINA_API_KEY' ? 'test-jina-key' : undefined,
              },
            },
          ],
        }).compile();

        const rerankService =
          moduleWithConfig.get<RetrievalService>(RetrievalService);

        chunkRepository.query.mockResolvedValueOnce([
          {
            chunkId: CHUNK_ID_1,
            documentId: DOC_ID,
            chunkIndex: 0,
            pageNumber: 1,
            content: 'Serial Number: 058 Confidence 5',
            embeddingModel: 'jina-embeddings-v3',
            metadata: {},
            filename: 'serial.pdf',
            mimeType: 'application/pdf',
            distance: 0.3,
            score: 0.7,
          },
          {
            chunkId: CHUNK_ID_2,
            documentId: DOC_ID,
            chunkIndex: 1,
            pageNumber: 2,
            content: 'Where do you see yourself in five years? Software developer.',
            embeddingModel: 'jina-embeddings-v3',
            metadata: {},
            filename: 'qa.pdf',
            mimeType: 'application/pdf',
            distance: 0.35,
            score: 0.65,
          },
        ]);

        const result = await rerankService.retrieve({
          query: 'where you have seen yourself after 5 years',
          topK: 2,
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(result.chunks[0].chunkId).toBe(CHUNK_ID_2);
        expect(result.chunks[0].citationNumber).toBe(1);
        expect(result.chunks[1].chunkId).toBe(CHUNK_ID_1);
        expect(result.chunks[1].citationNumber).toBe(2);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('applies RETRIEVAL_MIN_SCORE from ConfigService when dto.minScore is omitted', async () => {
      const configuredService = new RetrievalService(
        chunkRepository as unknown as Repository<Chunk>,
        documentRepository as unknown as Repository<Document>,
        embeddingService as unknown as EmbeddingService,
        {
          get: jest.fn((key: string) =>
            key === 'RETRIEVAL_MIN_SCORE' ? '0.45' : undefined,
          ),
        } as unknown as ConfigService,
      );



      const vector = makeVector();
      embeddingService.embedText.mockResolvedValueOnce(vector);
      chunkRepository.query.mockResolvedValueOnce([]);

      await configuredService.retrieve({ query: 'policy question' });

      const [, params] = chunkRepository.query.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(params).toContain(0.45);
    });
  });
});
