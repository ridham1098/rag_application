import { Test, TestingModule } from '@nestjs/testing';
import { Chunk } from '../entities';
import { EmbeddingController } from './embedding.controller';
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingService,
  JINA_EMBEDDING_MODEL,
} from './embedding.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';

describe('EmbeddingController', () => {
  let controller: EmbeddingController;
  let embeddingService: {
    findPendingChunks: jest.Mock;
    processPendingChunks: jest.Mock;
  };

  beforeEach(async () => {
    embeddingService = {
      findPendingChunks: jest.fn().mockResolvedValue([]),
      processPendingChunks: jest.fn().mockResolvedValue({
        processedCount: 1,
        model: JINA_EMBEDDING_MODEL,
        dimensions: EMBEDDING_DIMENSIONS,
        completedDocumentIds: [DOC_ID],
        chunks: [],
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmbeddingController],
      providers: [
        {
          provide: EmbeddingService,
          useValue: embeddingService,
        },
      ],
    }).compile();

    controller = module.get<EmbeddingController>(EmbeddingController);
  });

  it('returns count and pending chunks from GET /embedding/pending', async () => {
    const chunk = Object.assign(new Chunk(), {
      id: '22222222-2222-4222-8222-222222222222',
      documentId: DOC_ID,
      chunkIndex: 0,
    });
    embeddingService.findPendingChunks.mockResolvedValueOnce([chunk]);

    const result = await controller.getPendingChunks(DOC_ID, 10);

    expect(embeddingService.findPendingChunks).toHaveBeenCalledWith({
      documentId: DOC_ID,
      limit: 10,
    });
    expect(result).toEqual({ count: 1, chunks: [chunk] });
  });

  it('forwards body and query parameters to processPendingChunks on POST /embedding/process', async () => {
    await controller.processPending({
      documentId: DOC_ID,
      limit: 20,
    });

    expect(embeddingService.processPendingChunks).toHaveBeenCalledWith({
      documentId: DOC_ID,
      limit: 20,
    });
  });

  it('forwards documentId param on POST /embedding/documents/:documentId', async () => {
    await controller.processDocumentPending(DOC_ID, { limit: 15 });

    expect(embeddingService.processPendingChunks).toHaveBeenCalledWith({
      documentId: DOC_ID,
      limit: 15,
    });
  });
});
