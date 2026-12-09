import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { RetrievalController } from './retrieval.controller';
import { RetrievalService } from './retrieval.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

describe('RetrievalController', () => {
  let controller: RetrievalController;
  let retrievalService: {
    retrieve: jest.Mock;
  };

  beforeEach(async () => {
    retrievalService = {
      retrieve: jest.fn().mockResolvedValue({
        query: 'what is rag?',
        topK: 5,
        totalFound: 0,
        chunks: [],
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [RetrievalController],
      providers: [
        {
          provide: RetrievalService,
          useValue: retrievalService,
        },
      ],
    }).compile();

    controller = module.get<RetrievalController>(RetrievalController);
  });

  it('forwards RetrievDto from POST /retrieval/search to RetrievalService', async () => {
    const dto = {
      query: 'what is rag?',
      topK: 3,
      documentId: DOC_ID,
      userId: USER_ID,
      minScore: 0.4,
    };

    await controller.search(dto);

    expect(retrievalService.retrieve).toHaveBeenCalledWith(dto);
  });

  it('parses query params on GET /retrieval/search and forwards to RetrievalService', async () => {
    await controller.searchByQuery('what is rag?', 4, DOC_ID, USER_ID, '0.6');

    expect(retrievalService.retrieve).toHaveBeenCalledWith({
      query: 'what is rag?',
      topK: 4,
      documentId: DOC_ID,
      userId: USER_ID,
      minScore: 0.6,
    });
  });

  it('throws BadRequestException on GET /retrieval/search when minScore is invalid', () => {
    expect(() =>
      controller.searchByQuery('what is rag?', undefined, undefined, undefined, 'abc'),
    ).toThrow(BadRequestException);
    expect(retrievalService.retrieve).not.toHaveBeenCalled();
  });
});
