
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DEFAULT_JINA_BASE_URL,
  DEFAULT_JINA_TIMEOUT_MS,
  EMBEDDING_DIMENSIONS,
  EmbeddingService,
} from '../embedding/embedding.service';
import { Chunk, Document, DocumentStatus } from '../entities';
import {
  type RetrievDto,
  type RetrievalResult,
  type RetrievedChunk,
} from './dto/retriev.dto';

export const DEFAULT_TOP_K = 5;
export const MAX_TOP_K = 50;
export const RRF_K = 60;
export const MIN_HYBRID_CANDIDATES = 20;
export const MAX_HYBRID_CANDIDATES = 100;
export const JINA_RERANK_MODEL = 'jina-reranker-v2-base-multilingual';
export const MAX_RERANK_CANDIDATES = 25;

interface JinaRerankResultItem {
  index: number;
  relevance_score: number;
}

interface JinaRerankResponse {
  results?: JinaRerankResultItem[];
  detail?: string;
  error?: { message?: string };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface RetrievalQueryRow {
  chunkId: string;
  documentId: string;
  chunkIndex: number | string;
  pageNumber: number | string | null;
  content: string;
  embeddingModel: string;
  metadata: Record<string, unknown> | null;
  filename: string;
  mimeType: string | null;
  distance: number | string;
  score: number | string;
  keywordScore?: number | string | null;
  rrfScore?: number | string | null;
}

@Injectable()
export class RetrievalService {
  private readonly logger = new Logger(RetrievalService.name);

  constructor(
    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly embeddingService: EmbeddingService,
    @Optional()
    private readonly configService?: ConfigService,
  ) { }

  private validateUserId(userId: string): string {
    if (typeof userId !== 'string' || userId.trim().length === 0) {
      throw new UnauthorizedException(
        'Authenticated user is required.',
      );
    }

    return userId.trim();
  }

  /**
   * Performs hybrid retrieval combining pgvector cosine similarity
   * and PostgreSQL full-text search using Reciprocal Rank Fusion.
   * When userId is provided, results are scoped to that user; otherwise shared across all completed documents.
   */
  async retrieve(
    dto: RetrievDto,
    userId?: string,
  ): Promise<RetrievalResult> {
    const authenticatedUserId =
      userId !== undefined ? this.validateUserId(userId) : undefined;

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
    const topK = this.resolveTopK(dto.topK);
    const documentId = this.validateOptionalUuid(dto.documentId);
    const minScore = this.resolveMinScore(dto.minScore);

    if (documentId) {
      const document = await this.documentRepository.findOne({
        where: authenticatedUserId !== undefined
          ? {
              id: documentId,
              userId: authenticatedUserId,
              status: DocumentStatus.COMPLETED,
            }
          : {
              id: documentId,
              status: DocumentStatus.COMPLETED,
            },
      });

      if (!document) {
        throw new NotFoundException(
          `Completed document with id "${documentId}" not found.`,
        );
      }
    }

    const queryVector = await this.embeddingService.embedText(query);
    const vectorLiteral = this.formatVectorLiteral(queryVector);

    const candidateLimit = Math.min(
      Math.max(topK * 4, MIN_HYBRID_CANDIDATES),
      MAX_HYBRID_CANDIDATES,
    );

    const params: Array<string | number> = [
      vectorLiteral,
      DocumentStatus.COMPLETED,
      query,
    ];

    const whereClauses: string[] = [
      'c.embedding IS NOT NULL',
      'd.status = $2',
    ];

    if (authenticatedUserId !== undefined) {
      params.push(authenticatedUserId);
      whereClauses.push(`d.user_id = $${params.length}`);
    }

    if (documentId) {
      params.push(documentId);
      whereClauses.push(`c.document_id = $${params.length}`);
    }

    if (minScore !== undefined) {
      params.push(minScore);
      whereClauses.push(
        `(1 - (c.embedding <=> $1::vector)) >= $${params.length}`,
      );
    }

    params.push(candidateLimit);
    const candidateLimitParamIndex = params.length;

    const jinaApiKey = this.configService?.get<string>('JINA_API_KEY')?.trim();
    const sqlLimit =
      jinaApiKey && jinaApiKey.length > 0
        ? Math.min(Math.max(topK * 4, MIN_HYBRID_CANDIDATES), MAX_RERANK_CANDIDATES)
        : topK;

    params.push(sqlLimit);
    const limitParamIndex = params.length;

    const sql = `
      WITH query_ts AS (
        SELECT NULLIF(
          regexp_replace(
            plainto_tsquery('english', $3)::text,
            ' & ',
            ' | ',
            'g'
          ),
          ''
        )::tsquery AS q
      ),
      base_chunks AS (
        SELECT
          c.id AS "chunkId",
          c.document_id AS "documentId",
          c.chunk_index AS "chunkIndex",
          c.page_number AS "pageNumber",
          c.content AS "content",
          c.embedding_model AS "embeddingModel",
          c.metadata AS "metadata",
          d.filename AS "filename",
          d.mime_type AS "mimeType",
          (c.embedding <=> $1::vector) AS "distance",
          (1 - (c.embedding <=> $1::vector)) AS "score",
          COALESCE(
            ts_rank_cd(
              to_tsvector('english', c.content),
              (SELECT q FROM query_ts)
            ),
            0.0
          ) AS "keywordScore"
        FROM chunks c
        INNER JOIN documents d ON d.id = c.document_id
        WHERE ${whereClauses.join(' AND ')}
      ),
      vector_candidates AS (
        SELECT
          "chunkId",
          ROW_NUMBER() OVER (
            ORDER BY "distance" ASC, "chunkIndex" ASC
          ) AS vector_rank
        FROM base_chunks
        ORDER BY "distance" ASC, "chunkIndex" ASC
        LIMIT $${candidateLimitParamIndex}
      ),
      keyword_candidates AS (
        SELECT
          "chunkId",
          ROW_NUMBER() OVER (
            ORDER BY "keywordScore" DESC, "distance" ASC
          ) AS keyword_rank
        FROM base_chunks
        WHERE (SELECT q FROM query_ts) IS NOT NULL
          AND to_tsvector('english', "content") @@ (SELECT q FROM query_ts)
        ORDER BY "keywordScore" DESC, "distance" ASC
        LIMIT $${candidateLimitParamIndex}
      ),
      fused AS (
        SELECT
          COALESCE(v."chunkId", k."chunkId") AS "chunkId",
          (
            COALESCE(
              1.5 / (${RRF_K} + v.vector_rank),
              0.0
            ) +
            COALESCE(
              1.0 / (${RRF_K} + k.keyword_rank),
              0.0
            )
          ) AS "rrfScore"
        FROM vector_candidates v
        FULL OUTER JOIN keyword_candidates k
          ON v."chunkId" = k."chunkId"
      )
      SELECT
        b."chunkId",
        b."documentId",
        b."chunkIndex",
        b."pageNumber",
        b."content",
        b."embeddingModel",
        b."metadata",
        b."filename",
        b."mimeType",
        b."distance",
        b."score",
        b."keywordScore",
        f."rrfScore"
      FROM fused f
      INNER JOIN base_chunks b
        ON b."chunkId" = f."chunkId"
      ORDER BY
        f."rrfScore" DESC,
        b."distance" ASC,
        b."chunkIndex" ASC
      LIMIT $${limitParamIndex}
    `;

    const rows = (await this.chunkRepository.query(
      sql,
      params,
    )) as RetrievalQueryRow[];

    let chunks: RetrievedChunk[] = rows.map((row, index) => ({
      chunkId: row.chunkId,
      documentId: row.documentId,
      chunkIndex: Number(row.chunkIndex),
      pageNumber:
        row.pageNumber !== null && row.pageNumber !== undefined
          ? Number(row.pageNumber)
          : null,
      content: row.content,
      embeddingModel: row.embeddingModel,
      metadata: row.metadata ?? {},
      filename: row.filename,
      mimeType: row.mimeType,
      distance: Number(row.distance),
      score: Number(row.score),
      ...(row.keywordScore !== null &&
        row.keywordScore !== undefined
        ? { keywordScore: Number(row.keywordScore) }
        : {}),
      ...(row.rrfScore !== null && row.rrfScore !== undefined
        ? { rrfScore: Number(row.rrfScore) }
        : {}),
      citationNumber: index + 1,
    }));

    if (jinaApiKey && chunks.length > 1) {
      chunks = await this.rerankWithJina(query, chunks, topK, jinaApiKey);
    } else if (chunks.length > topK) {
      chunks = chunks.slice(0, topK);
    }

    const scoreSummary =
      chunks.length === 0
        ? 'none'
        : chunks
            .map(
              (chunk) =>
                `[${chunk.citationNumber}] ${chunk.filename}#${chunk.chunkIndex}(p${chunk.pageNumber ?? '?'}) score=${chunk.score.toFixed(4)}` +
                (chunk.keywordScore !== undefined
                  ? ` kw=${chunk.keywordScore.toFixed(4)}`
                  : '') +
                (chunk.rrfScore !== undefined
                  ? ` rrf=${chunk.rrfScore.toFixed(4)}`
                  : ''),
            )
            .join(' | ');

    this.logger.log(
      `Retrieval queryLength=${query.length} minScore=${minScore ?? 'none'} totalFound=${chunks.length} scores=[${scoreSummary}]`,
    );

    return {
      query,
      topK,
      totalFound: chunks.length,
      chunks,
    };
  }

  private async rerankWithJina(
    query: string,
    chunks: RetrievedChunk[],
    topK: number,
    apiKey: string,
  ): Promise<RetrievedChunk[]> {
    const rawBaseUrl =
      this.configService?.get<string>('JINA_BASE_URL')?.trim() ||
      DEFAULT_JINA_BASE_URL;
    const baseUrl = rawBaseUrl.replace(/\/+$/, '');
    const model =
      this.configService?.get<string>('JINA_RERANK_MODEL')?.trim() ||
      JINA_RERANK_MODEL;

    try {
      const response = await fetch(`${baseUrl}/rerank`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          query,
          top_n: Math.min(topK, chunks.length),
          return_documents: false,
          documents: chunks.map((chunk) => chunk.content),
        }),
        signal: AbortSignal.timeout(DEFAULT_JINA_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(
          `Jina Rerank API returned HTTP ${response.status}; falling back to hybrid RRF ranking.`,
        );
        return chunks.slice(0, topK);
      }

      const payload = (await response.json()) as JinaRerankResponse;
      if (!Array.isArray(payload.results) || payload.results.length === 0) {
        return chunks.slice(0, topK);
      }

      const reranked: RetrievedChunk[] = [];
      const seenIndices = new Set<number>();

      for (const item of payload.results) {
        if (
          typeof item.index !== 'number' ||
          item.index < 0 ||
          item.index >= chunks.length ||
          seenIndices.has(item.index)
        ) {
          continue;
        }
        seenIndices.add(item.index);
        reranked.push({
          ...chunks[item.index],
          citationNumber: reranked.length + 1,
        });
        if (reranked.length >= topK) break;
      }

      return reranked.length > 0 ? reranked : chunks.slice(0, topK);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Jina Rerank failed (${message}); falling back to hybrid RRF ranking.`,
      );
      return chunks.slice(0, topK);
    }
  }

  private resolveTopK(topK?: number): number {
    if (topK === undefined) {
      return DEFAULT_TOP_K;
    }

    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new BadRequestException(
        `topK must be an integer between 1 and ${MAX_TOP_K}.`,
      );
    }

    return topK;
  }

  private validateOptionalUuid(
    value: string | undefined,
  ): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (typeof value !== 'string') {
      throw new BadRequestException(
        'Invalid documentId. Expected a valid UUID string.',
      );
    }

    const trimmed = value.trim();

    if (!UUID_PATTERN.test(trimmed)) {
      throw new BadRequestException(
        `Invalid documentId "${value}". Expected a valid UUID.`,
      );
    }

    return trimmed;
  }

  private resolveMinScore(minScore?: number): number | undefined {
    const rawValue =
      minScore !== undefined
        ? minScore
        : this.configService?.get<string | number>('RETRIEVAL_MIN_SCORE');

    if (
      rawValue === undefined ||
      rawValue === null ||
      (typeof rawValue === 'string' && rawValue.trim().length === 0)
    ) {
      return undefined;
    }

    const parsed =
      typeof rawValue === 'number' ? rawValue : Number(rawValue.trim());

    if (!Number.isFinite(parsed) || parsed < -1 || parsed > 1) {
      throw new BadRequestException(
        'minScore must be a finite number between -1 and 1.',
      );
    }

    return parsed;
  }

  private formatVectorLiteral(vector: readonly number[]): string {
    if (
      !Array.isArray(vector) ||
      vector.length !== EMBEDDING_DIMENSIONS ||
      !vector.every(
        (val) =>
          typeof val === 'number' && Number.isFinite(val),
      )
    ) {
      throw new InternalServerErrorException(
        `Expected a ${EMBEDDING_DIMENSIONS}-dimensional numeric query embedding.`,
      );
    }

    return `[${vector.join(',')}]`;
  }
}
