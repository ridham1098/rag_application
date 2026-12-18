
import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Chunk } from '../entities';

import {
  EmbeddingService,
  type ProcessPendingEmbeddingsResult,
} from './embedding.service';

import {
  ProcessDocumentPendingDto,
  ProcessPendingDto,
} from './dto/process-pending.dto';

export interface PendingChunksResponse {
  count: number;
  chunks: Chunk[];
}

@Controller('embedding')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin', 'admin')
export class EmbeddingController {
  constructor(
    private readonly embeddingService: EmbeddingService,
  ) { }

  @Get('pending')
  async getPendingChunks(
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    documentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true }))
    limit?: number,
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
    @Body() body?: ProcessPendingDto,
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    queryDocumentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true }))
    queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId: body?.documentId ?? queryDocumentId,
      limit: body?.limit ?? queryLimit,
    });
  }

  @Post('documents/:documentId')
  processDocumentPending(
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Body() body?: ProcessDocumentPendingDto,
    @Query('limit', new ParseIntPipe({ optional: true }))
    queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId,
      limit: body?.limit ?? queryLimit,
    });
  }
}
