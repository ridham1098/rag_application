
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

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { type AuthenticatedUser } from '../auth/strategies/jwt.strategy';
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
@UseGuards(JwtAuthGuard)
export class EmbeddingController {
  constructor(
    private readonly embeddingService: EmbeddingService,
  ) { }

  @Get('pending')
  async getPendingChunks(
    @CurrentUser() user: AuthenticatedUser,
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    documentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true }))
    limit?: number,
  ): Promise<PendingChunksResponse> {
    const chunks = await this.embeddingService.findPendingChunks({
      documentId,
      limit,
      userId: user.userId,
    });

    return {
      count: chunks.length,
      chunks,
    };
  }

  @Post('process')
  processPending(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ProcessPendingDto,
    @Query('documentId', new ParseUUIDPipe({ optional: true }))
    queryDocumentId?: string,
    @Query('limit', new ParseIntPipe({ optional: true }))
    queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId: body?.documentId ?? queryDocumentId,
      limit: body?.limit ?? queryLimit,
      userId: user.userId,
    });
  }

  @Post('documents/:documentId')
  processDocumentPending(
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ProcessDocumentPendingDto,
    @Query('limit', new ParseIntPipe({ optional: true }))
    queryLimit?: number,
  ): Promise<ProcessPendingEmbeddingsResult> {
    return this.embeddingService.processPendingChunks({
      documentId,
      limit: body?.limit ?? queryLimit,
      userId: user.userId,
    });
  }
}
