
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChunkingService } from '../chunking/chunking.service';
import {
  DocumentProcessingService,
  isSupportedDocumentFile,
  type SupportedDocumentFormat,
  type UploadedDocumentFile,
} from '../document-processing/document-processing.service';
import { Chunk, Document, DocumentStatus } from '../entities';

export { isSupportedDocumentFile, type UploadedDocumentFile };

export const PENDING_EMBEDDING_MODEL = 'pending';

export interface UploadDocumentResult {
  document: Document;
  extractedText: string;
  format: SupportedDocumentFormat;
  characterCount: number;
  pageCount?: number;
  chunkCount: number;
  chunks: Chunk[];
}

const ALLOWED_STATUSES = new Set<string>(Object.values(DocumentStatus));

@Injectable()
export class DocumentsService {
  constructor(
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,

    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,

    private readonly documentProcessingService: DocumentProcessingService,
    private readonly chunkingService: ChunkingService,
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
   * Uploads a document and stores its extracted chunks.
   */
  async createFromUpload(
    file: UploadedDocumentFile | undefined,
    userId: string,
  ): Promise<UploadDocumentResult> {
    this.validateUserId(userId);

    if (!file) {
      throw new BadRequestException('File is required');
    }

    if (!isSupportedDocumentFile(file.originalname, file.mimetype)) {
      throw new BadRequestException(
        'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
      );
    }

    if (!file.buffer || file.size === 0 || file.buffer.length === 0) {
      throw new BadRequestException('Uploaded file is empty.');
    }

    const document = this.documentRepository.create({
      filename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: String(file.size),
      userId,
      status: DocumentStatus.PROCESSING,
    });

    const savedDocument = await this.documentRepository.save(document);

    try {
      const extracted =
        await this.documentProcessingService.extractText(file);

      const chunkMetadata = {
        format: extracted.format,
        filename: file.originalname,
      };

      const generatedChunks = extracted.pages?.length
        ? this.chunkingService.chunkPages(extracted.pages, {
          metadata: chunkMetadata,
        })
        : this.chunkingService.chunkText(extracted.text, {
          metadata: chunkMetadata,
        });

      if (generatedChunks.length === 0) {
        throw new BadRequestException(
          'No text chunks could be generated from the uploaded file.',
        );
      }

      const chunkEntities = generatedChunks.map((chunk) =>
        this.chunkRepository.create({
          documentId: savedDocument.id,
          chunkIndex: chunk.chunkIndex,
          pageNumber: chunk.pageNumber,
          content: chunk.content,
          embedding: null,
          embeddingModel: PENDING_EMBEDDING_MODEL,
          metadata: chunk.metadata,
        }),
      );

      const savedChunks =
        await this.chunkRepository.save(chunkEntities);

      savedDocument.status = DocumentStatus.UPLOADED;

      const updatedDocument =
        await this.documentRepository.save(savedDocument);

      return {
        document: updatedDocument,
        extractedText: extracted.text,
        format: extracted.format,
        characterCount: extracted.characterCount,
        ...(extracted.pageCount !== undefined
          ? { pageCount: extracted.pageCount }
          : {}),
        chunkCount: savedChunks.length,
        chunks: savedChunks,
      };
    } catch (error) {
      await this.chunkRepository
        .delete({ documentId: savedDocument.id })
        .catch(() => undefined);

      savedDocument.status = DocumentStatus.FAILED;

      await this.documentRepository.save(savedDocument);

      throw error;
    }
  }

  /**
   * Returns only the authenticated user's documents.
   */
  async findAll(userId: string): Promise<Document[]> {
    this.validateUserId(userId);

    return this.documentRepository.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Finds a document only if it belongs to the authenticated user.
   */
  async findOne(
    id: string,
    userId: string,
  ): Promise<Document> {
    this.validateUserId(userId);

    const document = await this.documentRepository.findOne({
      where: { id, userId },
    });

    if (!document) {
      throw new NotFoundException(
        `Document with id "${id}" not found`,
      );
    }

    return document;
  }

  /**
   * Returns chunks only after verifying document ownership.
   */
  async findChunks(
    documentId: string,
    userId: string,
  ): Promise<Chunk[]> {
    await this.findOne(documentId, userId);

    return this.chunkRepository.find({
      where: { documentId },
      order: { chunkIndex: 'ASC' },
    });
  }

  /**
   * Updates status only for the authenticated user's document.
   */
  async updateStatus(
    id: string,
    status: DocumentStatus,
    userId: string,
  ): Promise<Document> {
    this.validateUserId(userId);

    if (!ALLOWED_STATUSES.has(status)) {
      throw new BadRequestException(
        `Invalid status "${String(status)}". Allowed values: ${Object.values(DocumentStatus).join(', ')}`,
      );
    }

    const document = await this.findOne(id, userId);

    document.status = status;

    return this.documentRepository.save(document);
  }

  /**
   * Deletes only the authenticated user's document and its chunks.
   */
  async remove(
    id: string,
    userId: string,
  ): Promise<{ deleted: true; id: string }> {
    const document = await this.findOne(id, userId);

    await this.chunkRepository.delete({
      documentId: document.id,
    });

    await this.documentRepository.delete({
      id: document.id,
      userId,
    });

    return {
      deleted: true,
      id: document.id,
    };
  }
}
