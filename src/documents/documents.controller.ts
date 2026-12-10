
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { type AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { Chunk, Document, DocumentStatus } from '../entities';

import {
  DocumentsService,
  isSupportedDocumentFile,
  type UploadDocumentResult,
  type UploadedDocumentFile,
} from './documents.service';

const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

@Controller('documents')
@UseGuards(JwtAuthGuard)
export class DocumentsController {
  constructor(
    private readonly documentsService: DocumentsService,
  ) { }

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_FILE_SIZE_BYTES,
      },
      fileFilter: (_req, file, callback) => {
        if (
          !isSupportedDocumentFile(
            file.originalname,
            file.mimetype,
          )
        ) {
          callback(
            new BadRequestException(
              'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
            ),
            false,
          );
          return;
        }

        callback(null, true);
      },
    }),
  )
  uploadDocument(
    @UploadedFile() file: UploadedDocumentFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UploadDocumentResult> {
    if (!file) {
      throw new BadRequestException('Please upload a document file.');
    }

    return this.documentsService.createFromUpload(
      file,
      user.userId,
    );
  }

  @Get()
  findAll(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Document[]> {
    return this.documentsService.findAll(user.userId);
  }

  @Get(':id/chunks')
  findChunks(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Chunk[]> {
    return this.documentsService.findChunks(
      id,
      user.userId,
    );
  }

  @Get(':id')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Document> {
    return this.documentsService.findOne(
      id,
      user.userId,
    );
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('status') status: DocumentStatus,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Document> {
    return this.documentsService.updateStatus(
      id,
      status,
      user.userId,
    );
  }

  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ deleted: true; id: string }> {
    return this.documentsService.remove(
      id,
      user.userId,
    );
  }
}
