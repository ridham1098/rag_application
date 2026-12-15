import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ChunkingService } from '../chunking/chunking.service';
import { DocumentProcessingService } from '../document-processing/document-processing.service';
import { Chunk, Document, DocumentStatus } from '../entities';
import {
  DocumentsService,
  isSupportedDocumentFile,
  PENDING_EMBEDDING_MODEL,
  type UploadedDocumentFile,
} from './documents.service';

const USER_ID = '22222222-2222-2222-2222-222222222222';

describe('DocumentsService', () => {
  let service: DocumentsService;
  let documentRepository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };
  let chunkRepository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    delete: jest.Mock;
  };
  let documentProcessingService: {
    extractText: jest.Mock;
  };

  beforeEach(async () => {
    documentRepository = {
      create: jest.fn((data: Partial<Document>) => data as Document),
      save: jest.fn(async (doc: Document) =>
        Object.assign(
          new Document(),
          {
            id: '11111111-1111-1111-1111-111111111111',
            createdAt: new Date('2026-12-01T00:00:00Z'),
          },
          doc,
        ),
      ),
      find: jest.fn(),
      findOne: jest.fn(),
      delete: jest.fn(),
    };

    chunkRepository = {
      create: jest.fn((data: Partial<Chunk>) => data as Chunk),
      save: jest.fn(async (chunks: Chunk[]) =>
        chunks.map((chunk, idx) =>
          Object.assign(new Chunk(), { id: `chunk-${idx}` }, chunk),
        ),
      ),
      find: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 0 }),
    };

    documentProcessingService = {
      extractText: jest.fn().mockResolvedValue({
        text: 'Extracted sample text',
        format: 'pdf',
        characterCount: 21,
        pageCount: 1,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DocumentsService,
        ChunkingService,
        {
          provide: getRepositoryToken(Document),
          useValue: documentRepository,
        },
        {
          provide: getRepositoryToken(Chunk),
          useValue: chunkRepository,
        },
        {
          provide: DocumentProcessingService,
          useValue: documentProcessingService,
        },
      ],
    }).compile();

    service = module.get<DocumentsService>(DocumentsService);
  });

  describe('file type validation', () => {
    it('accepts PDF, DOCX, TXT, and CSV files', () => {
      expect(isSupportedDocumentFile('notes.pdf', 'application/pdf')).toBe(
        true,
      );
      expect(
        isSupportedDocumentFile(
          'report.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ),
      ).toBe(true);
      expect(isSupportedDocumentFile('readme.txt', 'text/plain')).toBe(true);
      expect(isSupportedDocumentFile('data.csv', 'text/csv')).toBe(true);
    });

    it('rejects unsupported file extensions', () => {
      expect(isSupportedDocumentFile('image.png', 'image/png')).toBe(false);
      expect(isSupportedDocumentFile('script.js', 'application/javascript')).toBe(
        false,
      );
    });
  });

  describe('createFromUpload', () => {
    it('saves document metadata and returns extracted text', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'guide.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('pdf'),
      };

      const result = await service.createFromUpload(
        file,
        '22222222-2222-2222-2222-222222222222',
      );

      expect(documentRepository.create).toHaveBeenCalledWith({
        filename: 'guide.pdf',
        mimeType: 'application/pdf',
        sizeBytes: '1024',
        userId: '22222222-2222-2222-2222-222222222222',
        status: DocumentStatus.PROCESSING,
      });
      expect(documentProcessingService.extractText).toHaveBeenCalledWith(file);
      expect(chunkRepository.create).toHaveBeenCalledWith({
        documentId: '11111111-1111-1111-1111-111111111111',
        chunkIndex: 0,
        pageNumber: null,
        content: 'Extracted sample text',
        embedding: null,
        embeddingModel: PENDING_EMBEDDING_MODEL,
        metadata: {
          format: 'pdf',
          filename: 'guide.pdf',
          chunkUnit: 'characters',
          charStart: 0,
          charEnd: 21,
          characterCount: 21,
        },
      });
      expect(chunkRepository.save).toHaveBeenCalledTimes(1);
      expect(result.document.status).toBe(DocumentStatus.UPLOADED);
      expect(result.extractedText).toBe('Extracted sample text');
      expect(result.format).toBe('pdf');
      expect(result.characterCount).toBe(21);
      expect(result.pageCount).toBe(1);
      expect(result.chunkCount).toBe(1);
      expect(result.chunks).toHaveLength(1);
      expect(result.chunks[0].content).toBe('Extracted sample text');
    });

    it('chunks PDF pages with page numbers when pages are returned', async () => {
      documentProcessingService.extractText.mockResolvedValueOnce({
        text: 'Page 1 content\n\nPage 2 content',
        format: 'pdf',
        characterCount: 30,
        pageCount: 2,
        pages: [
          { pageNumber: 1, text: 'Page 1 content' },
          { pageNumber: 2, text: 'Page 2 content' },
        ],
      });

      const file: UploadedDocumentFile = {
        originalname: 'multi.pdf',
        mimetype: 'application/pdf',
        size: 512,
        buffer: Buffer.from('%PDF-1.4'),
      };

      const result = await service.createFromUpload(file, USER_ID);

      expect(result.chunkCount).toBe(2);
      expect(result.chunks[0].pageNumber).toBe(1);
      expect(result.chunks[0].chunkIndex).toBe(0);
      expect(result.chunks[1].pageNumber).toBe(2);
      expect(result.chunks[1].chunkIndex).toBe(1);
    });

    it('marks document as failed and cleans up chunks when text extraction or saving throws', async () => {
      documentProcessingService.extractText.mockRejectedValueOnce(
        new BadRequestException('Failed to parse PDF file'),
      );
      const file: UploadedDocumentFile = {
        originalname: 'corrupt.pdf',
        mimetype: 'application/pdf',
        size: 128,
        buffer: Buffer.from('corrupt'),
      };

      await expect(service.createFromUpload(file, USER_ID)).rejects.toThrow(
        BadRequestException,
      );

      expect(chunkRepository.delete).toHaveBeenCalledWith({
        documentId: '11111111-1111-1111-1111-111111111111',
      });
      expect(documentRepository.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: DocumentStatus.FAILED }),
      );
    });

    it('throws BadRequestException when file is missing, empty, or unsupported', async () => {
      await expect(
        service.createFromUpload(undefined, USER_ID),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createFromUpload(
          {
            originalname: 'empty.txt',
            mimetype: 'text/plain',
            size: 0,
            buffer: Buffer.alloc(0),
          },
          USER_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createFromUpload(
          {
            originalname: 'bad.exe',
            mimetype: 'application/x-msdownload',
            size: 10,
            buffer: Buffer.from('x'),
          },
          USER_ID,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAll and findOne', () => {
    it('returns documents filtered by userId when provided', async () => {
      const docs = [{ id: '1', filename: 'a.txt' } as Document];
      documentRepository.find.mockResolvedValue(docs);

      const result = await service.findAll('user-1');

      expect(documentRepository.find).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        order: { createdAt: 'DESC' },
      });
      expect(result).toEqual(docs);
    });

    it('throws NotFoundException when document does not exist', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(service.findOne('missing-id', USER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('findChunks', () => {
    it('returns document chunks ordered by chunkIndex', async () => {
      const existing = { id: 'doc-1' } as Document;
      const chunks = [{ id: 'c1', chunkIndex: 0 } as Chunk];
      documentRepository.findOne.mockResolvedValue(existing);
      chunkRepository.find.mockResolvedValue(chunks);

      const result = await service.findChunks('doc-1', USER_ID);

      expect(chunkRepository.find).toHaveBeenCalledWith({
        where: { documentId: 'doc-1' },
        order: { chunkIndex: 'ASC' },
      });
      expect(result).toEqual(chunks);
    });
  });

  describe('updateStatus', () => {
    it('updates status for valid DocumentStatus', async () => {
      const existing = {
        id: 'doc-1',
        status: DocumentStatus.UPLOADED,
      } as Document;
      documentRepository.findOne.mockResolvedValue(existing);

      const updated = await service.updateStatus(
        'doc-1',
        DocumentStatus.PROCESSING,
        USER_ID,
      );

      expect(updated.status).toBe(DocumentStatus.PROCESSING);
      expect(documentRepository.save).toHaveBeenCalledWith(existing);
    });

    it('throws BadRequestException for invalid status', async () => {
      await expect(
        service.updateStatus('doc-1', 'invalid' as DocumentStatus, USER_ID),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('remove', () => {
    it('deletes related chunks and the document', async () => {
      const existing = { id: 'doc-1' } as Document;
      documentRepository.findOne.mockResolvedValue(existing);

      const result = await service.remove('doc-1', USER_ID);

      expect(chunkRepository.delete).toHaveBeenCalledWith({
        documentId: 'doc-1',
      });
      expect(documentRepository.delete).toHaveBeenCalledWith({
        id: 'doc-1',
        userId: USER_ID,
      });
      expect(result).toEqual({ deleted: true, id: 'doc-1' });
    });
  });

  describe('chunkCount attachment', () => {
    it('attaches chunkCount from chunkRepository query builder on findAll and findOne', async () => {
      const getRawManyMock = jest
        .fn()
        .mockResolvedValue([{ documentId: 'doc-1', count: '12' }]);
      const groupByMock = jest.fn().mockReturnValue({ getRawMany: getRawManyMock });
      const whereMock = jest.fn().mockReturnValue({ groupBy: groupByMock });
      const addSelectMock = jest.fn().mockReturnValue({ where: whereMock });
      const selectMock = jest.fn().mockReturnValue({ addSelect: addSelectMock });

      (chunkRepository as unknown as { createQueryBuilder: jest.Mock }).createQueryBuilder =
        jest.fn().mockReturnValue({ select: selectMock });

      const doc1 = { id: 'doc-1', filename: 'a.pdf' } as Document;
      const doc2 = { id: 'doc-2', filename: 'b.pdf' } as Document;
      documentRepository.find.mockResolvedValueOnce([doc1, doc2]);

      const allDocs = await service.findAll(USER_ID);
      expect(allDocs[0].chunkCount).toBe(12);
      expect(allDocs[1].chunkCount).toBe(0);

      getRawManyMock.mockResolvedValueOnce([{ documentId: 'doc-1', count: '12' }]);
      documentRepository.findOne.mockResolvedValueOnce({ id: 'doc-1', filename: 'a.pdf' } as Document);

      const singleDoc = await service.findOne('doc-1', USER_ID);
      expect(singleDoc.chunkCount).toBe(12);
    });
  });
});
