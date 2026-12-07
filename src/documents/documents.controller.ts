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
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Chunk, Document, DocumentStatus } from '../entities';
import {
  DocumentsService,
  isSupportedDocumentFile,
  type UploadDocumentResult,
  type UploadedDocumentFile,
} from './documents.service';

const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) { }

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_SIZE_BYTES },
      fileFilter: (_req, file, callback) => {
        if (!isSupportedDocumentFile(file.originalname, file.mimetype)) {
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
    @Body('userId', new ParseUUIDPipe({ optional: true })) userId?: string,
  ): Promise<UploadDocumentResult> {
    return this.documentsService.createFromUpload(file, userId);
  }

  @Get()
  findAll(
    @Query('userId', new ParseUUIDPipe({ optional: true })) userId?: string,
  ): Promise<Document[]> {
    return this.documentsService.findAll(userId);
  }

  @Get(':id/chunks')
  findChunks(@Param('id', ParseUUIDPipe) id: string): Promise<Chunk[]> {
    return this.documentsService.findChunks(id);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<Document> {
    return this.documentsService.findOne(id);
  }

  @Patch(':id/status')
  updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('status') status: DocumentStatus,
  ): Promise<Document> {
    return this.documentsService.updateStatus(id, status);
  }

  @Delete(':id')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.documentsService.remove(id);
  }
}
