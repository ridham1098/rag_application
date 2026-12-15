
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { PENDING_EMBEDDING_MODEL } from '../documents/documents.service';
import { Chunk, Document, DocumentStatus } from '../entities';

export const JINA_EMBEDDING_MODEL = 'jina-embeddings-v3';
export const EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_JINA_BASE_URL = 'https://api.jina.ai/v1';
export const DEFAULT_EMBEDDING_BATCH_SIZE = 50;
export const DEFAULT_PROCESS_LIMIT = 100;
export const MAX_PROCESS_LIMIT = 1000;
export const DEFAULT_JINA_TIMEOUT_MS = 30_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface FindPendingChunksOptions {
  documentId?: string;
  limit?: number;
  userId?: string;
}

export interface ProcessPendingEmbeddingsOptions {
  documentId?: string;
  limit?: number;
  userId?: string;
}

export interface EmbeddedChunkSummary {
  id: string;
  documentId: string;
  chunkIndex: number;
  embeddingModel: string;
  dimensions: number;
}

export interface ProcessPendingEmbeddingsResult {
  processedCount: number;
  model: string;
  dimensions: number;
  completedDocumentIds: string[];
  chunks: EmbeddedChunkSummary[];
}

interface JinaEmbeddingDatum {
  index: number;
  embedding: unknown;
}

interface JinaEmbeddingResponse {
  data?: JinaEmbeddingDatum[];
  model?: string;
  detail?: string;
  error?: {
    message?: string;
  };
}

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);

  constructor(
    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly configService: ConfigService,
  ) { }

  private validateUserId(userId: string): string {
    if (typeof userId !== 'string' || userId.trim().length === 0) {
      throw new UnauthorizedException(
        'Authenticated user is required.',
      );
    }

    return userId.trim();
  }

  async findPendingChunks(
    options: FindPendingChunksOptions = {},
  ): Promise<Chunk[]> {
    const userId =
      options.userId !== undefined
        ? this.validateUserId(options.userId)
        : undefined;
    const documentId = this.validateOptionalDocumentId(options.documentId);
    const limit = this.resolveLimit(options.limit);

    const userFilter =
      userId !== undefined ? { document: { userId } } : {};

    return this.chunkRepository.find({
      where: documentId
        ? [
          {
            documentId,
            embeddingModel: PENDING_EMBEDDING_MODEL,
            ...userFilter,
          },
          {
            documentId,
            embedding: IsNull(),
            ...userFilter,
          },
        ]
        : [
          {
            embeddingModel: PENDING_EMBEDDING_MODEL,
            ...userFilter,
          },
          {
            embedding: IsNull(),
            ...userFilter,
          },
        ],
      order: {
        documentId: 'ASC',
        chunkIndex: 'ASC',
      },
      take: limit,
    });
  }

  /**
   * Generates 1024-dimensional embeddings using Jina AI,
   * saves them in PostgreSQL and completes fully embedded documents.
   */
  async processPendingChunks(
    options: ProcessPendingEmbeddingsOptions = {},
  ): Promise<ProcessPendingEmbeddingsResult> {
    const userId =
      options.userId !== undefined
        ? this.validateUserId(options.userId)
        : undefined;
    const documentId = this.validateOptionalDocumentId(options.documentId);
    const limit = this.resolveLimit(options.limit);

    if (documentId) {
      const document = await this.documentRepository.findOne({
        where: userId !== undefined ? { id: documentId, userId } : { id: documentId },
      });

      if (!document) {
        throw new NotFoundException(
          `Document with id "${documentId}" not found`,
        );
      }
    }

    const pendingChunks = await this.findPendingChunks({
      documentId,
      limit,
      userId,
    });

    const model = this.getEmbeddingModel();

    if (pendingChunks.length === 0) {
      return {
        processedCount: 0,
        model,
        dimensions: EMBEDDING_DIMENSIONS,
        completedDocumentIds: [],
        chunks: [],
      };
    }

    for (const chunk of pendingChunks) {
      if (!chunk.content || chunk.content.trim().length === 0) {
        throw new BadRequestException(
          `Chunk "${chunk.id}" has empty content and cannot be embedded.`,
        );
      }
    }

    const updatedChunks: Chunk[] = [];

    for (
      let offset = 0;
      offset < pendingChunks.length;
      offset += DEFAULT_EMBEDDING_BATCH_SIZE
    ) {
      const batch = pendingChunks.slice(
        offset,
        offset + DEFAULT_EMBEDDING_BATCH_SIZE,
      );

      const vectors = await this.requestEmbeddingsBatch(
        batch.map((chunk) => chunk.content),
        model,
        'retrieval.passage',
      );

      const chunksToSave = batch.map((chunk, index) => {
        chunk.embedding = vectors[index];
        chunk.embeddingModel = model;
        return chunk;
      });

      const savedBatch = await this.chunkRepository.save(chunksToSave);
      updatedChunks.push(...savedBatch);
    }

    const touchedDocumentIds = [
      ...new Set(updatedChunks.map((chunk) => chunk.documentId)),
    ];

    const completedDocumentIds = await this.markCompletedDocuments(
      touchedDocumentIds,
      userId,
    );

    return {
      processedCount: updatedChunks.length,
      model,
      dimensions: EMBEDDING_DIMENSIONS,
      completedDocumentIds,
      chunks: updatedChunks.map((chunk) => ({
        id: chunk.id,
        documentId: chunk.documentId,
        chunkIndex: chunk.chunkIndex,
        embeddingModel: chunk.embeddingModel,
        dimensions: Array.isArray(chunk.embedding)
          ? chunk.embedding.length
          : EMBEDDING_DIMENSIONS,
      })),
    };
  }

  /**
   * Generates a single embedding vector for arbitrary text.
   * Uses retrieval.query for search queries.
   */
  async embedText(text: string): Promise<number[]> {
    if (!text || text.trim().length === 0) {
      throw new BadRequestException(
        'Text for embedding must not be empty.',
      );
    }

    const [vector] = await this.embedTexts([text], 'retrieval.query');
    return vector;
  }

  async embedTexts(
    texts: readonly string[],
    task: 'retrieval.query' | 'retrieval.passage' = 'retrieval.query',
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    for (let i = 0; i < texts.length; i += 1) {
      if (!texts[i] || texts[i].trim().length === 0) {
        throw new BadRequestException(
          `Input text at index ${i} must not be empty.`,
        );
      }
    }

    const model = this.getEmbeddingModel();
    const results: number[][] = [];

    for (
      let offset = 0;
      offset < texts.length;
      offset += DEFAULT_EMBEDDING_BATCH_SIZE
    ) {
      const batch = texts.slice(
        offset,
        offset + DEFAULT_EMBEDDING_BATCH_SIZE,
      );

      const vectors = await this.requestEmbeddingsBatch(
        batch,
        model,
        task,
      );

      results.push(...vectors);
    }

    return results;
  }

  private getEmbeddingModel(): string {
    const configured = this.configService
      .get<string>('JINA_EMBEDDING_MODEL')
      ?.trim();

    return configured && configured.length > 0
      ? configured
      : JINA_EMBEDDING_MODEL;
  }

  private validateOptionalDocumentId(
    documentId?: string,
  ): string | undefined {
    if (documentId === undefined) {
      return undefined;
    }

    if (typeof documentId !== 'string') {
      throw new BadRequestException(
        'Invalid documentId. Expected a valid UUID string.',
      );
    }

    const trimmed = documentId.trim();

    if (!UUID_PATTERN.test(trimmed)) {
      throw new BadRequestException(
        `Invalid documentId "${documentId}". Expected a valid UUID.`,
      );
    }

    return trimmed;
  }

  private resolveLimit(limit?: number): number {
    if (limit === undefined) {
      return DEFAULT_PROCESS_LIMIT;
    }

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_PROCESS_LIMIT
    ) {
      throw new BadRequestException(
        `limit must be an integer between 1 and ${MAX_PROCESS_LIMIT}.`,
      );
    }

    return limit;
  }

  private async markCompletedDocuments(
    documentIds: readonly string[],
    userId?: string,
  ): Promise<string[]> {
    const completedDocumentIds: string[] = [];
    const userFilter =
      userId !== undefined ? { document: { userId } } : {};

    for (const documentId of documentIds) {
      const remainingPending = await this.chunkRepository.count({
        where: [
          {
            documentId,
            embeddingModel: PENDING_EMBEDDING_MODEL,
            ...userFilter,
          },
          {
            documentId,
            embedding: IsNull(),
            ...userFilter,
          },
        ],
      });

      if (remainingPending === 0) {
        await this.documentRepository.update(
          userId !== undefined ? { id: documentId, userId } : { id: documentId },
          {
            status: DocumentStatus.COMPLETED,
          },
        );

        completedDocumentIds.push(documentId);
      }
    }

    return completedDocumentIds;
  }

  private async requestEmbeddingsBatch(
    inputs: readonly string[],
    model: string,
    task: 'retrieval.query' | 'retrieval.passage',
  ): Promise<number[][]> {
    const apiKey = this.configService
      .get<string>('JINA_API_KEY')
      ?.trim();

    if (!apiKey) {
      throw new InternalServerErrorException(
        'JINA_API_KEY is not configured.',
      );
    }

    const rawBaseUrl =
      this.configService.get<string>('JINA_BASE_URL')?.trim() ||
      DEFAULT_JINA_BASE_URL;

    const baseUrl = rawBaseUrl.replace(/\/+$/, '');
    const timeoutMs = this.resolveTimeoutMs();

    let response: Response;

    try {
      response = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          task,
          dimensions: EMBEDDING_DIMENSIONS,
          input: inputs,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      this.logger.error(
        `Failed to reach Jina AI Embeddings API: ${message}`,
      );

      throw new BadGatewayException(
        `Failed to reach Jina AI Embeddings API: ${message}`,
      );
    }

    let payload: JinaEmbeddingResponse;

    try {
      payload = (await response.json()) as JinaEmbeddingResponse;
    } catch {
      throw new BadGatewayException(
        `Jina AI Embeddings API returned invalid JSON (HTTP ${response.status}).`,
      );
    }

    if (!response.ok) {
      const upstreamMessage =
        payload.error?.message ??
        payload.detail ??
        `HTTP ${response.status}`;

      this.logger.error(
        `Jina AI Embeddings API returned error (${response.status}): ${upstreamMessage}`,
      );

      throw new BadGatewayException(
        `Jina AI Embeddings API error: ${upstreamMessage}`,
      );
    }

    return this.extractValidatedVectors(payload, inputs.length);
  }

  private resolveTimeoutMs(): number {
    const rawTimeout =
      this.configService.get<string>('JINA_TIMEOUT_MS');

    if (!rawTimeout) {
      return DEFAULT_JINA_TIMEOUT_MS;
    }

    const parsed = Number(rawTimeout);

    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_JINA_TIMEOUT_MS;
  }

  private extractValidatedVectors(
    payload: JinaEmbeddingResponse,
    expectedCount: number,
  ): number[][] {
    if (
      !Array.isArray(payload.data) ||
      payload.data.length !== expectedCount
    ) {
      const actualCount = Array.isArray(payload.data)
        ? payload.data.length
        : 0;

      throw new BadGatewayException(
        `Jina AI Embeddings API returned ${actualCount} embedding(s), expected ${expectedCount}.`,
      );
    }

    const sorted = [...payload.data].sort(
      (a, b) => a.index - b.index,
    );

    const vectors: number[][] = [];

    for (let i = 0; i < sorted.length; i += 1) {
      const item = sorted[i];

      if (item.index !== i) {
        throw new BadGatewayException(
          `Jina AI Embeddings API returned unexpected item index ${item.index} at position ${i}.`,
        );
      }

      if (!this.isValidEmbeddingVector(item.embedding)) {
        const receivedLength = Array.isArray(item.embedding)
          ? item.embedding.length
          : 'non-array';

        throw new BadGatewayException(
          `Expected ${EMBEDDING_DIMENSIONS}-dimensional numeric embedding at index ${i}, got ${String(receivedLength)}.`,
        );
      }

      vectors.push(item.embedding);
    }

    return vectors;
  }

  private isValidEmbeddingVector(
    value: unknown,
  ): value is number[] {
    if (
      !Array.isArray(value) ||
      value.length !== EMBEDDING_DIMENSIONS
    ) {
      return false;
    }

    return value.every(
      (element) =>
        typeof element === 'number' &&
        Number.isFinite(element),
    );
  }
}
