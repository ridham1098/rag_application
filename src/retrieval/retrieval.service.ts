
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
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
  constructor(
    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly embeddingService: EmbeddingService,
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
   * Results are always restricted to the authenticated user.
   */
  async retrieve(
    dto: RetrievDto,
    userId: string,
  ): Promise<RetrievalResult> {
    const authenticatedUserId = this.validateUserId(userId);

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

    // Verify that a requested document belongs to this user.
    if (documentId) {
      const document = await this.documentRepository.findOne({
        where: {
          id: documentId,
          userId: authenticatedUserId,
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
      authenticatedUserId,
    ];

    const whereClauses: string[] = [
      'c.embedding IS NOT NULL',
      'd.status = $2',
      'd.user_id = $4',
    ];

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

    params.push(topK);
    const limitParamIndex = params.length;

    const sql = `
      WITH base_chunks AS (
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
          ts_rank_cd(
            to_tsvector('english', c.content),
            websearch_to_tsquery('english', $3)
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
        WHERE to_tsvector('english', "content")
          @@ websearch_to_tsquery('english', $3)
        ORDER BY "keywordScore" DESC, "distance" ASC
        LIMIT $${candidateLimitParamIndex}
      ),
      fused AS (
        SELECT
          COALESCE(v."chunkId", k."chunkId") AS "chunkId",
          (
            COALESCE(
              1.0 / (${RRF_K} + v.vector_rank),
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

    const chunks: RetrievedChunk[] = rows.map((row, index) => ({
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

    return {
      query,
      topK,
      totalFound: chunks.length,
      chunks,
    };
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
    if (minScore === undefined) {
      return undefined;
    }

    if (
      typeof minScore !== 'number' ||
      !Number.isFinite(minScore) ||
      minScore < -1 ||
      minScore > 1
    ) {
      throw new BadRequestException(
        'minScore must be a finite number between -1 and 1.',
      );
    }

    return minScore;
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
