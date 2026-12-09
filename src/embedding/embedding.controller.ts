import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Chunk } from '../entities';
import {
  EmbeddingService,
  type ProcessPendingEmbeddingsResult,
} from './embedding.service';

export interface ProcessPendingBody {
  documentId?: string;
  limit?: number;
}

export interface PendingChunksResponse {
  count: number;
  chunks: Chunk[];
}

@Controller('embedding')
export class EmbeddingController {
  constructor(private readonly embeddingService: EmbeddingService) {}

  @Get('pending')
  async getPendingChunks(
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    documentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ): Promise<PendingChunksResponse> {
    const chunks = await this.embeddingService.findPendingChunks({
      documentId,
      limit,
    });
    return {
      count: chunks.length,
      chunks,
    };
  }

  @Post('process')
  processPending(
    @Body() body?: ProcessPendingBody,
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    queryDocumentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId: body?.documentId ?? queryDocumentId,
      limit: body?.limit ?? queryLimit,
    });
  }

  @Post('documents/:documentId')
  processDocumentPending(
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body?: { limit?: number },
    @Query('limit', new ParseIntPipe({ optional: true })) queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId,
      limit: body?.limit ?? queryLimit,
    });
  }
}
