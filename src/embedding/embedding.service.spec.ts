
import {
  BadGatewayException,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { IsNull } from 'typeorm';
import { PENDING_EMBEDDING_MODEL } from '../documents/documents.service';
import { Chunk, Document, DocumentStatus } from '../entities';
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingService,
  JINA_EMBEDDING_MODEL,
} from './embedding.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '99999999-9999-4999-8999-999999999999';
const CHUNK_ID_1 = '22222222-2222-4222-8222-222222222222';
const CHUNK_ID_2 = '33333333-3333-4333-8333-333333333333';

function makeVector(
  seed: number,
  length = EMBEDDING_DIMENSIONS,
): number[] {
  return Array.from({ length }, (_, index) =>
    Number(((seed + index) * 0.0001).toFixed(6)),
  );
}

function makeChunk(overrides: Partial<Chunk> = {}): Chunk {
  return Object.assign(new Chunk(), {
    id: CHUNK_ID_1,
    documentId: DOC_ID,
    chunkIndex: 0,
    pageNumber: 1,
    content: 'Sample chunk content',
    embedding: null,
    embeddingModel: PENDING_EMBEDDING_MODEL,
    metadata: {},
    ...overrides,
  });
}

describe('EmbeddingService', () => {
  let service: EmbeddingService;

  let chunkRepository: {
    find: jest.Mock;
    save: jest.Mock;
    count: jest.Mock;
  };

  let documentRepository: {
    findOne: jest.Mock;
    update: jest.Mock;
  };

  let configValues: Record<string, string | undefined>;
  let fetchSpy: jest.SpyInstance;

  beforeEach(async () => {
    configValues = {
      JINA_API_KEY: 'test-jina-key',
    };

    chunkRepository = {
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(async (chunks: Chunk[]) => chunks),
      count: jest.fn().mockResolvedValue(0),
    };

    documentRepository = {
      findOne: jest.fn().mockResolvedValue(
        Object.assign(new Document(), {
          id: DOC_ID,
          filename: 'guide.pdf',
          status: DocumentStatus.UPLOADED,
        }),
      ),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    const configService = {
      get: jest.fn((key: string) => configValues[key]),
    };

    fetchSpy = jest.spyOn(globalThis, 'fetch');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmbeddingService,
        {
          provide: getRepositoryToken(Chunk),
          useValue: chunkRepository,
        },
        {
          provide: getRepositoryToken(Document),
          useValue: documentRepository,
        },
        {
          provide: ConfigService,
          useValue: configService,
        },
      ],
    }).compile();

    service = module.get<EmbeddingService>(EmbeddingService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('findPendingChunks', () => {
    it('queries pending chunks without documentId using default limit', async () => {
      const pending = [makeChunk()];
      chunkRepository.find.mockResolvedValueOnce(pending);

      const result = await service.findPendingChunks({ userId: USER_ID });

      expect(result).toEqual(pending);

      expect(chunkRepository.find).toHaveBeenCalledWith({
        where: [
          {
            embeddingModel: PENDING_EMBEDDING_MODEL,
            document: { userId: USER_ID },
          },
          {
            embedding: IsNull(),
            document: { userId: USER_ID },
          },
        ],
        order: { documentId: 'ASC', chunkIndex: 'ASC' },
        take: 100,
      });
    });

    it('filters pending chunks by documentId and custom limit', async () => {
      await service.findPendingChunks({
        userId: USER_ID,
        documentId: DOC_ID,
        limit: 25,
      });

      expect(chunkRepository.find).toHaveBeenCalledWith({
        where: [
          {
            documentId: DOC_ID,
            embeddingModel: PENDING_EMBEDDING_MODEL,
            document: { userId: USER_ID },
          },
          {
            documentId: DOC_ID,
            embedding: IsNull(),
            document: { userId: USER_ID },
          },
        ],
        order: { documentId: 'ASC', chunkIndex: 'ASC' },
        take: 25,
      });
    });

    it('throws BadRequestException for invalid documentId or invalid limit', async () => {
      await expect(
        service.findPendingChunks({ userId: USER_ID, documentId: 'not-a-uuid' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.findPendingChunks({ userId: USER_ID, limit: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.findPendingChunks({ userId: USER_ID, limit: 1001 }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('processPendingChunks', () => {
    it('returns zero counts without calling Jina when no pending chunks exist', async () => {
      chunkRepository.find.mockResolvedValueOnce([]);

      const result = await service.processPendingChunks({ userId: USER_ID });

      expect(result).toEqual({
        processedCount: 0,
        model: JINA_EMBEDDING_MODEL,
        dimensions: EMBEDDING_DIMENSIONS,
        completedDocumentIds: [],
        chunks: [],
      });

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when documentId does not exist', async () => {
      documentRepository.findOne.mockResolvedValueOnce(null);

      await expect(
        service.processPendingChunks({ userId: USER_ID, documentId: DOC_ID }),
      ).rejects.toThrow(NotFoundException);

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('calls Jina API, saves 1024-dimensional embeddings and marks document completed', async () => {
      const chunk1 = makeChunk({
        id: CHUNK_ID_1,
        chunkIndex: 0,
        content: 'First chunk content',
      });

      const chunk2 = makeChunk({
        id: CHUNK_ID_2,
        chunkIndex: 1,
        content: 'Second chunk content',
      });

      chunkRepository.find.mockResolvedValueOnce([chunk1, chunk2]);
      chunkRepository.count.mockResolvedValueOnce(0);

      const vec1 = makeVector(1);
      const vec2 = makeVector(2);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: JINA_EMBEDDING_MODEL,
            data: [
              { index: 1, embedding: vec2 },
              { index: 0, embedding: vec1 },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const result = await service.processPendingChunks({
        userId: USER_ID,
        documentId: DOC_ID,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const [url, init] = fetchSpy.mock.calls[0] as [
        string,
        RequestInit,
      ];

      expect(url).toBe('https://api.jina.ai/v1/embeddings');
      expect(init.method).toBe('POST');

      expect(init.headers).toEqual({
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-jina-key',
      });

      expect(JSON.parse(init.body as string)).toEqual({
        model: JINA_EMBEDDING_MODEL,
        task: 'retrieval.passage',
        dimensions: EMBEDDING_DIMENSIONS,
        input: ['First chunk content', 'Second chunk content'],
      });

      expect(chunk1.embedding).toEqual(vec1);
      expect(chunk1.embeddingModel).toBe(JINA_EMBEDDING_MODEL);

      expect(chunk2.embedding).toEqual(vec2);
      expect(chunk2.embeddingModel).toBe(JINA_EMBEDDING_MODEL);

      expect(chunkRepository.save).toHaveBeenCalledWith([chunk1, chunk2]);

      expect(documentRepository.update).toHaveBeenCalledWith(
        { id: DOC_ID, userId: USER_ID },
        { status: DocumentStatus.COMPLETED },
      );

      expect(result).toEqual({
        processedCount: 2,
        model: JINA_EMBEDDING_MODEL,
        dimensions: EMBEDDING_DIMENSIONS,
        completedDocumentIds: [DOC_ID],
        chunks: [
          {
            id: CHUNK_ID_1,
            documentId: DOC_ID,
            chunkIndex: 0,
            embeddingModel: JINA_EMBEDDING_MODEL,
            dimensions: EMBEDDING_DIMENSIONS,
          },
          {
            id: CHUNK_ID_2,
            documentId: DOC_ID,
            chunkIndex: 1,
            embeddingModel: JINA_EMBEDDING_MODEL,
            dimensions: EMBEDDING_DIMENSIONS,
          },
        ],
      });
    });

    it('does not mark document completed when pending chunks still exist', async () => {
      const chunk1 = makeChunk({
        id: CHUNK_ID_1,
        content: 'Chunk 1',
      });

      chunkRepository.find.mockResolvedValueOnce([chunk1]);
      chunkRepository.count.mockResolvedValueOnce(3);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: makeVector(5) }],
          }),
          { status: 200 },
        ),
      );

      const result = await service.processPendingChunks({
        userId: USER_ID,
        limit: 1,
      });

      expect(result.completedDocumentIds).toEqual([]);
      expect(documentRepository.update).not.toHaveBeenCalled();
    });

    it('batches more than 50 chunks across multiple Jina requests', async () => {
      const manyChunks = Array.from({ length: 55 }, (_, index) =>
        makeChunk({
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          chunkIndex: index,
          content: `Chunk text ${index}`,
        }),
      );

      chunkRepository.find.mockResolvedValueOnce(manyChunks);
      chunkRepository.count.mockResolvedValueOnce(0);

      fetchSpy
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              data: Array.from({ length: 50 }, (_, index) => ({
                index,
                embedding: makeVector(index),
              })),
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              data: Array.from({ length: 5 }, (_, index) => ({
                index,
                embedding: makeVector(50 + index),
              })),
            }),
            { status: 200 },
          ),
        );

      const result = await service.processPendingChunks({ userId: USER_ID });

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(chunkRepository.save).toHaveBeenCalledTimes(2);
      expect(result.processedCount).toBe(55);
    });

    it('throws InternalServerErrorException when JINA_API_KEY is missing', async () => {
      configValues.JINA_API_KEY = undefined;
      chunkRepository.find.mockResolvedValueOnce([makeChunk()]);

      await expect(
        service.processPendingChunks({ userId: USER_ID }),
      ).rejects.toThrow(InternalServerErrorException);

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('throws BadGatewayException when Jina returns wrong dimensions', async () => {
      chunkRepository.find.mockResolvedValueOnce([makeChunk()]);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: makeVector(1, 512) }],
          }),
          { status: 200 },
        ),
      );

      await expect(
        service.processPendingChunks({ userId: USER_ID }),
      ).rejects.toThrow(BadGatewayException);

      expect(chunkRepository.save).not.toHaveBeenCalled();
    });

    it('throws BadGatewayException when Jina returns an HTTP error', async () => {
      chunkRepository.find.mockResolvedValueOnce([makeChunk()]);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: 'Invalid API key',
          }),
          { status: 401 },
        ),
      );

      await expect(
        service.processPendingChunks({ userId: USER_ID }),
      ).rejects.toThrow(BadGatewayException);

      expect(chunkRepository.save).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when a pending chunk has empty content', async () => {
      chunkRepository.find.mockResolvedValueOnce([
        makeChunk({ content: '   ' }),
      ]);

      await expect(
        service.processPendingChunks({ userId: USER_ID }),
      ).rejects.toThrow(BadRequestException);

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('embedText', () => {
    it('throws BadRequestException when text is empty', async () => {
      await expect(service.embedText('   ')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('returns a 1024-dimensional embedding using retrieval.query', async () => {
      const vector = makeVector(7);

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ index: 0, embedding: vector }],
          }),
          { status: 200 },
        ),
      );

      const result = await service.embedText('What is RAG?');

      expect(result).toEqual(vector);
      expect(result).toHaveLength(EMBEDDING_DIMENSIONS);

      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];

      expect(JSON.parse(init.body as string)).toEqual({
        model: JINA_EMBEDDING_MODEL,
        task: 'retrieval.query',
        dimensions: EMBEDDING_DIMENSIONS,
        input: ['What is RAG?'],
      });
    });
  });
});
