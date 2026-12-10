
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Conversation,
  Message,
  MessageSource,
} from '../entities';
import {
  type ChatHistoryMessage,
  GenerationService,
  type GenerationSource,
  type GenerationUsage,
} from '../generation/generation.service';
import { type CreateConversationDto } from './dto/create-conversation.dto';
import { type SendMessageDto } from './dto/send-message.dto';

export const MAX_HISTORY_MESSAGES = 20;
export const MAX_AUTO_TITLE_LENGTH = 80;

export interface ConversationWithMessages extends Conversation {
  messages: Message[];
}

export interface SendMessageResult {
  conversation: Conversation;
  userMessage: Message;
  assistantMessage: Message;
  sources: GenerationSource[];
  model?: string;
  usage?: GenerationUsage;
}

@Injectable()
export class ConversationsService {
  constructor(
    @InjectRepository(Conversation)
    private readonly conversationRepository: Repository<Conversation>,

    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,

    @InjectRepository(MessageSource)
    private readonly messageSourceRepository: Repository<MessageSource>,

    private readonly generationService: GenerationService,
  ) { }

  private validateUserId(userId: string): void {
    if (
      typeof userId !== 'string' ||
      userId.trim().length === 0
    ) {
      throw new UnauthorizedException(
        'Authenticated user is required.',
      );
    }
  }

  /**
   * Creates a conversation for the authenticated user.
   */
  async create(
    dto: CreateConversationDto = {},
    userId: string,
  ): Promise<Conversation> {
    this.validateUserId(userId);

    const trimmedTitle = dto.title?.trim();

    const conversation = this.conversationRepository.create({
      userId,
      title:
        trimmedTitle && trimmedTitle.length > 0
          ? trimmedTitle
          : null,
    });

    return this.conversationRepository.save(conversation);
  }

  /**
   * Returns only the authenticated user's conversations.
   */
  async findAll(userId: string): Promise<Conversation[]> {
    this.validateUserId(userId);

    return this.conversationRepository.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Fetches a conversation only if it belongs to the user.
   */
  async findOne(
    id: string,
    userId: string,
  ): Promise<ConversationWithMessages> {
    this.validateUserId(userId);

    const conversation = await this.conversationRepository.findOne({
      where: { id, userId },
    });

    if (!conversation) {
      throw new NotFoundException(
        `Conversation with id "${id}" not found`,
      );
    }

    const messages = await this.messageRepository.find({
      where: { conversationId: conversation.id },
      relations: { sources: true },
      order: { createdAt: 'ASC', id: 'ASC' },
    });

    for (const message of messages) {
      if (Array.isArray(message.sources)) {
        message.sources.sort(
          (a, b) => a.citationNumber - b.citationNumber,
        );
      }
    }

    return Object.assign(conversation, { messages });
  }

  /**
   * Sends a message only inside the authenticated user's conversation.
   */
  async sendMessage(
    conversationId: string,
    dto: SendMessageDto,
    userId: string,
  ): Promise<SendMessageResult> {
    this.validateUserId(userId);

    if (
      !dto ||
      typeof dto.query !== 'string' ||
      dto.query.trim().length === 0
    ) {
      throw new BadRequestException(
        'query must be a non-empty string.',
      );
    }

    const query = dto.query.trim();

    const conversation = await this.conversationRepository.findOne({
      where: {
        id: conversationId,
        userId,
      },
    });

    if (!conversation) {
      throw new NotFoundException(
        `Conversation with id "${conversationId}" not found`,
      );
    }

    const priorMessages = await this.messageRepository.find({
      where: { conversationId: conversation.id },
      order: { createdAt: 'ASC', id: 'ASC' },
    });

    const history: ChatHistoryMessage[] = priorMessages
      .filter(
        (msg): msg is Message & {
          role: 'user' | 'assistant';
        } =>
          msg.role === 'user' || msg.role === 'assistant',
      )
      .slice(-MAX_HISTORY_MESSAGES)
      .map((msg) => ({
        role: msg.role,
        content: msg.content,
      }));

    // Always pass authenticated user's ID to generation.
    const generated = await this.generationService.generateAnswer({
      query,
      userId,
      topK: dto.topK,
      documentId: dto.documentId,
      minScore: dto.minScore,
      temperature: dto.temperature,
      history,
    });

    let activeConversation = conversation;

    if (!activeConversation.title) {
      activeConversation.title = this.buildAutoTitle(query);

      activeConversation =
        await this.conversationRepository.save(activeConversation);
    }

    const userMessage = await this.messageRepository.save(
      this.messageRepository.create({
        conversationId: activeConversation.id,
        role: 'user',
        content: query,
      }),
    );

    const assistantMessage = await this.messageRepository.save(
      this.messageRepository.create({
        conversationId: activeConversation.id,
        role: 'assistant',
        content: generated.answer,
      }),
    );

    const seenChunkIds = new Set<string>();

    const uniqueSources = generated.sources.filter((source) => {
      if (seenChunkIds.has(source.chunkId)) {
        return false;
      }

      seenChunkIds.add(source.chunkId);
      return true;
    });

    if (uniqueSources.length > 0) {
      const sourceEntities = uniqueSources.map((source) =>
        this.messageSourceRepository.create({
          messageId: assistantMessage.id,
          chunkId: source.chunkId,
          citationNumber: source.citationNumber,
          score: source.score,
        }),
      );

      await this.messageSourceRepository.save(sourceEntities);
    }

    return {
      conversation: activeConversation,
      userMessage,
      assistantMessage,
      sources: generated.sources,
      ...(generated.model ? { model: generated.model } : {}),
      ...(generated.usage ? { usage: generated.usage } : {}),
    };
  }

  /**
   * Deletes only the authenticated user's conversation.
   */
  async remove(
    id: string,
    userId: string,
  ): Promise<{ deleted: true; id: string }> {
    const conversation = await this.conversationRepository.findOne({
      where: { id, userId },
    });

    if (!conversation) {
      throw new NotFoundException(
        `Conversation with id "${id}" not found`,
      );
    }

    await this.conversationRepository.delete({
      id: conversation.id,
      userId,
    });

    return {
      deleted: true,
      id: conversation.id,
    };
  }

  private buildAutoTitle(query: string): string {
    if (query.length <= MAX_AUTO_TITLE_LENGTH) {
      return query;
    }

    return `${query
      .slice(0, MAX_AUTO_TITLE_LENGTH - 3)
      .trimEnd()}...`;
  }
}
