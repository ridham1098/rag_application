
import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  DocumentProcessingService,
  isSupportedDocumentFile,
  type ExtractedDocumentText,
  type UploadedDocumentFile,
} from './document-processing.service';

const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

@Controller('document-processing')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin', 'admin')
export class DocumentProcessingController {
  constructor(
    private readonly documentProcessingService: DocumentProcessingService,
  ) {}

  @Post('extract')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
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
  extractText(
    @UploadedFile() file: UploadedDocumentFile | undefined,
  ): Promise<ExtractedDocumentText> {
    return this.documentProcessingService.extractText(file);
  }
}
