
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Conversation, Message, MessageSource } from '../entities';
import { GenerationService } from '../generation/generation.service';
import { ConversationsService } from './conversations.service';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const CHUNK_ID = '44444444-4444-4444-8444-444444444444';

describe('ConversationsService', () => {
  let service: ConversationsService;

  let conversationRepository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };

  let messageRepository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
  };

  let messageSourceRepository: {
    create: jest.Mock;
    save: jest.Mock;
  };

  let generationService: {
    generateAnswer: jest.Mock;
  };

  beforeEach(async () => {
    conversationRepository = {
      create: jest.fn((data: Partial<Conversation>) =>
        Object.assign(new Conversation(), data),
      ),
      save: jest.fn(async (conv: Conversation) =>
        Object.assign(new Conversation(), conv, {
          id: conv.id ?? CONV_ID,
          createdAt: conv.createdAt ?? new Date('2026-12-09T00:00:00Z'),
        }),
      ),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    let msgSeq = 0;

    messageRepository = {
      create: jest.fn((data: Partial<Message>) =>
        Object.assign(new Message(), data),
      ),
      save: jest.fn(async (msg: Message) => {
        msgSeq += 1;

        return Object.assign(new Message(), msg, {
          id: msg.id ?? `msg-${msgSeq}`,
          createdAt: msg.createdAt ?? new Date('2026-12-09T00:00:00Z'),
        });
      }),
      find: jest.fn().mockResolvedValue([]),
    };

    messageSourceRepository = {
      create: jest.fn((data: Partial<MessageSource>) =>
        Object.assign(new MessageSource(), data),
      ),
      save: jest.fn(async (sources: MessageSource[]) => sources),
    };

    generationService = {
      generateAnswer: jest.fn().mockResolvedValue({
        query: 'What is RAG?',
        answer: 'RAG stands for Retrieval-Augmented Generation [1].',
        model: 'openai/gpt-oss-20b',
        sources: [
          {
            citationNumber: 1,
            chunkId: CHUNK_ID,
            documentId: DOC_ID,
            filename: 'guide.pdf',
            content: 'RAG stands for Retrieval-Augmented Generation.',
            score: 0.9,
            pageNumber: 1,
          },
        ],
        usage: {
          promptTokens: 50,
          completionTokens: 12,
          totalTokens: 62,
        },
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ConversationsService,
        {
          provide: getRepositoryToken(Conversation),
          useValue: conversationRepository,
        },
        {
          provide: getRepositoryToken(Message),
          useValue: messageRepository,
        },
        {
          provide: getRepositoryToken(MessageSource),
          useValue: messageSourceRepository,
        },
        {
          provide: GenerationService,
          useValue: generationService,
        },
      ],
    }).compile();

    service = module.get<ConversationsService>(ConversationsService);
  });

  describe('create, findAll, findOne, remove', () => {
    it('creates and persists a new conversation', async () => {
      const result = await service.create(
        { title: '  My RAG Chat  ' },
        USER_ID,
      );

      expect(conversationRepository.create).toHaveBeenCalledWith({
        userId: USER_ID,
        title: 'My RAG Chat',
      });

      expect(conversationRepository.save).toHaveBeenCalledTimes(1);
      expect(result.id).toBe(CONV_ID);
      expect(result.title).toBe('My RAG Chat');
    });

    it('lists conversations filtered by userId ordered newest first', async () => {
      const rows = [
        Object.assign(new Conversation(), { id: CONV_ID }),
      ];

      conversationRepository.find.mockResolvedValueOnce(rows);

      const result = await service.findAll(USER_ID);

      expect(conversationRepository.find).toHaveBeenCalledWith({
        where: { userId: USER_ID },
        order: { createdAt: 'DESC' },
      });

      expect(result).toEqual(rows);
    });

    it('returns conversation with ordered messages and sorted sources', async () => {
      const conv = Object.assign(new Conversation(), {
        id: CONV_ID,
        title: 'Chat',
        userId: USER_ID,
      });

      const msg = Object.assign(new Message(), {
        id: 'm1',
        role: 'assistant',
        content: 'Answer',
        sources: [
          Object.assign(new MessageSource(), { citationNumber: 2 }),
          Object.assign(new MessageSource(), { citationNumber: 1 }),
        ],
      });

      conversationRepository.findOne.mockResolvedValueOnce(conv);
      messageRepository.find.mockResolvedValueOnce([msg]);

      const result = await service.findOne(CONV_ID, USER_ID);

      expect(conversationRepository.findOne).toHaveBeenCalledWith({
        where: { id: CONV_ID, userId: USER_ID },
      });

      expect(messageRepository.find).toHaveBeenCalledWith({
        where: { conversationId: CONV_ID },
        relations: {
          sources: {
            chunk: {
              document: true,
            },
          },
        },
        order: { createdAt: 'ASC', id: 'ASC' },
      });

      expect(
        result.messages[0].sources.map((s) => s.citationNumber),
      ).toEqual([1, 2]);
    });

    it('throws NotFoundException when conversation is missing on findOne or remove', async () => {
      conversationRepository.findOne.mockResolvedValue(null);

      await expect(
        service.findOne(CONV_ID, USER_ID),
      ).rejects.toThrow(NotFoundException);

      await expect(
        service.remove(CONV_ID, USER_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('deletes an existing conversation belonging to the user', async () => {
      conversationRepository.findOne.mockResolvedValueOnce(
        Object.assign(new Conversation(), {
          id: CONV_ID,
          userId: USER_ID,
        }),
      );

      const result = await service.remove(CONV_ID, USER_ID);

      expect(conversationRepository.findOne).toHaveBeenCalledWith({
        where: { id: CONV_ID, userId: USER_ID },
      });

      expect(conversationRepository.delete).toHaveBeenCalledWith({
        id: CONV_ID,
        userId: USER_ID,
      });

      expect(result).toEqual({
        deleted: true,
        id: CONV_ID,
      });
    });
  });

  describe('sendMessage', () => {
    it('throws BadRequestException when query is empty', async () => {
      await expect(
        service.sendMessage(
          CONV_ID,
          { query: '   ' },
          USER_ID,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when conversation does not exist', async () => {
      conversationRepository.findOne.mockResolvedValueOnce(null);

      await expect(
        service.sendMessage(
          CONV_ID,
          { query: 'What is RAG?' },
          USER_ID,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(conversationRepository.findOne).toHaveBeenCalledWith({
        where: { id: CONV_ID, userId: USER_ID },
      });
    });

    it('continues conversation with history, auto-titles, and saves user, assistant, and sources', async () => {
      const existingConversation = Object.assign(new Conversation(), {
        id: CONV_ID,
        userId: USER_ID,
        title: null,
      });

      conversationRepository.findOne.mockResolvedValueOnce(
        existingConversation,
      );

      messageRepository.find.mockResolvedValueOnce([
        Object.assign(new Message(), {
          role: 'user',
          content: 'Hi there',
        }),
        Object.assign(new Message(), {
          role: 'assistant',
          content: 'Hello! Ask me anything.',
        }),
      ]);

      const result = await service.sendMessage(
        CONV_ID,
        {
          query: '  What is RAG?  ',
          topK: 4,
          documentId: DOC_ID,
        },
        USER_ID,
      );

      expect(conversationRepository.findOne).toHaveBeenCalledWith({
        where: { id: CONV_ID, userId: USER_ID },
      });

      expect(generationService.generateAnswer).toHaveBeenCalledWith({
        query: 'What is RAG?',
        userId: USER_ID,
        topK: 4,
        documentId: DOC_ID,
        minScore: undefined,
        temperature: undefined,
        history: [
          { role: 'user', content: 'Hi there' },
          { role: 'assistant', content: 'Hello! Ask me anything.' },
        ],
      });

      expect(conversationRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: CONV_ID,
          title: 'What is RAG?',
        }),
      );

      expect(messageRepository.save).toHaveBeenCalledTimes(2);

      expect(result.userMessage.role).toBe('user');
      expect(result.userMessage.content).toBe('What is RAG?');

      expect(result.assistantMessage.role).toBe('assistant');
      expect(result.assistantMessage.content).toBe(
        'RAG stands for Retrieval-Augmented Generation [1].',
      );

      expect(messageSourceRepository.save).toHaveBeenCalledWith([
        expect.objectContaining({
          messageId: result.assistantMessage.id,
          chunkId: CHUNK_ID,
          citationNumber: 1,
          score: 0.9,
        }),
      ]);

      expect(result.sources).toHaveLength(1);
      expect(result.model).toBe('openai/gpt-oss-20b');
      expect(result.usage?.totalTokens).toBe(62);
    });
  });
});
