import {
  BadRequestException,
  InternalServerErrorException,
  UnprocessableEntityException,
} from '@nestjs/common';
import mammoth from 'mammoth';
import {
  InvalidPDFException,
  PasswordException,
  PDFParse,
} from 'pdf-parse';
import {
  DocumentProcessingService,
  isSupportedDocumentFile,
  type UploadedDocumentFile,
} from './document-processing.service';

jest.mock('pdf-parse', () => {
  const actual = jest.requireActual('pdf-parse');
  return {
    ...actual,
    PDFParse: jest.fn(),
  };
});

jest.mock('mammoth', () => ({
  __esModule: true,
  default: {
    extractRawText: jest.fn(),
  },
}));

const VALID_DOCX_BUFFER = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('fake-docx-bytes'),
]);

describe('DocumentProcessingService', () => {
  let service: DocumentProcessingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DocumentProcessingService();
  });

  describe('file type and signature validation', () => {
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
      expect(
        isSupportedDocumentFile('script.js', 'application/javascript'),
      ).toBe(false);
    });

    it('rejects spoofed PDF and DOCX signatures before parsing', async () => {
      await expect(
        service.extractText({
          originalname: 'fake.pdf',
          mimetype: 'application/pdf',
          size: 16,
          buffer: Buffer.from('not-a-real-pdf!!'),
        }),
      ).rejects.toThrow('Invalid PDF file signature.');

      await expect(
        service.extractText({
          originalname: 'fake.docx',
          mimetype:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 16,
          buffer: Buffer.from('plain-text-as-docx'),
        }),
      ).rejects.toThrow('Invalid DOCX file signature.');
    });

    it('rejects binary or invalid UTF-8 content disguised as TXT or CSV', async () => {
      await expect(
        service.extractText({
          originalname: 'binary.txt',
          mimetype: 'text/plain',
          size: 6,
          buffer: Buffer.from([0x48, 0x69, 0x00, 0x01, 0x02]),
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.extractText({
          originalname: 'bad-utf8.csv',
          mimetype: 'text/csv',
          size: 3,
          buffer: Buffer.from([0xff, 0xfe, 0xfd]),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('TXT extraction', () => {
    it('extracts and normalizes UTF-8 text from TXT files', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'notes.txt',
        mimetype: 'text/plain',
        size: 32,
        buffer: Buffer.from('\uFEFFHello\r\n\r\n\r\nWorld  ', 'utf8'),
      };

      const result = await service.extractText(file);

      expect(result).toEqual({
        text: 'Hello\n\nWorld',
        format: 'txt',
        characterCount: 12,
      });
    });

    it('throws UnprocessableEntityException for whitespace-only TXT files', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'blank.txt',
        mimetype: 'text/plain',
        size: 5,
        buffer: Buffer.from('   \r\n', 'utf8'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  describe('CSV extraction', () => {
    it('extracts readable lines and preserves empty cells to maintain column positions', async () => {
      const csv = 'name,role,dept\nAlice,"Senior, Engineer",\nBob,,Design\n';
      const file: UploadedDocumentFile = {
        originalname: 'team.csv',
        mimetype: 'text/csv',
        size: Buffer.byteLength(csv),
        buffer: Buffer.from(csv, 'utf8'),
      };

      const result = await service.extractText(file);

      expect(result).toEqual({
        text: 'name | role | dept\nAlice | Senior, Engineer | \nBob |  | Design',
        format: 'csv',
        characterCount: 62,
      });
    });

    it('throws BadRequestException on malformed CSV', async () => {
      const invalidCsv = 'name,role\n"unterminated,quote';
      const file: UploadedDocumentFile = {
        originalname: 'broken.csv',
        mimetype: 'text/csv',
        size: Buffer.byteLength(invalidCsv),
        buffer: Buffer.from(invalidCsv, 'utf8'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('DOCX extraction', () => {
    it('extracts text from valid DOCX files', async () => {
      const extractRawTextMock = mammoth.extractRawText as jest.Mock;
      extractRawTextMock.mockResolvedValue({
        value: 'Project Overview\r\n\r\nDetails here.',
      });

      const file: UploadedDocumentFile = {
        originalname: 'spec.docx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: VALID_DOCX_BUFFER.length,
        buffer: VALID_DOCX_BUFFER,
      };

      const result = await service.extractText(file);

      expect(extractRawTextMock).toHaveBeenCalledWith({ buffer: file.buffer });
      expect(result).toEqual({
        text: 'Project Overview\n\nDetails here.',
        format: 'docx',
        characterCount: 31,
      });
    });

    it('throws BadRequestException when DOCX archive is corrupt and InternalServerErrorException on unexpected failures', async () => {
      const extractRawTextMock = mammoth.extractRawText as jest.Mock;
      extractRawTextMock.mockRejectedValueOnce(new Error('Corrupt zip archive'));

      const file: UploadedDocumentFile = {
        originalname: 'corrupt.docx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: VALID_DOCX_BUFFER.length,
        buffer: VALID_DOCX_BUFFER,
      };

      await expect(service.extractText(file)).rejects.toThrow(
        BadRequestException,
      );

      extractRawTextMock.mockRejectedValueOnce(new Error('Out of memory'));
      await expect(service.extractText(file)).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  describe('PDF extraction', () => {
    it('extracts text and pageCount from valid PDF files and destroys parser', async () => {
      const getTextMock = jest.fn().mockResolvedValue({
        text: 'Page 1 content\n\nPage 2 content',
        total: 2,
        pages: [
          { num: 1, text: 'Page 1 content' },
          { num: 2, text: 'Page 2 content' },
        ],
      });
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const file: UploadedDocumentFile = {
        originalname: 'manual.pdf',
        mimetype: 'application/pdf',
        size: 256,
        buffer: Buffer.from('%PDF-1.4 fake'),
      };

      const result = await service.extractText(file);

      expect(PDFParse).toHaveBeenCalledWith({ data: file.buffer });
      expect(getTextMock).toHaveBeenCalled();
      expect(destroyMock).toHaveBeenCalled();
      expect(result).toEqual({
        text: 'Page 1 content\n\nPage 2 content',
        format: 'pdf',
        characterCount: 30,
        pageCount: 2,
        pages: [
          { pageNumber: 1, text: 'Page 1 content' },
          { pageNumber: 2, text: 'Page 2 content' },
        ],
      });
    });

    it('throws UnprocessableEntityException for scanned/image-only PDFs requiring OCR', async () => {
      const getTextMock = jest.fn().mockResolvedValue({
        text: '   \n\n  ',
        total: 2,
        pages: [],
      });
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const file: UploadedDocumentFile = {
        originalname: 'scanned.pdf',
        mimetype: 'application/pdf',
        size: 128,
        buffer: Buffer.from('%PDF-1.4 scanned'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(destroyMock).toHaveBeenCalled();
    });

    it('distinguishes invalid PDFs (400), encrypted PDFs (422), and internal parser failures (500)', async () => {
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      const getTextMock = jest
        .fn()
        .mockRejectedValueOnce(
          new InvalidPDFException('Invalid PDF structure'),
        )
        .mockRejectedValueOnce(new PasswordException('Password required', 1))
        .mockRejectedValueOnce(new Error('Worker thread crashed'));
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const file: UploadedDocumentFile = {
        originalname: 'broken.pdf',
        mimetype: 'application/pdf',
        size: 64,
        buffer: Buffer.from('%PDF-1.4 broken'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.extractText(file)).rejects.toThrow(
        UnprocessableEntityException,
      );
      await expect(service.extractText(file)).rejects.toThrow(
        InternalServerErrorException,
      );
      expect(destroyMock).toHaveBeenCalledTimes(3);
    });
  });

  describe('invalid and empty files', () => {
    it('rejects missing, empty, and unsupported files', async () => {
      await expect(service.extractText(undefined)).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        service.extractText({
          originalname: 'empty.txt',
          mimetype: 'text/plain',
          size: 0,
          buffer: Buffer.alloc(0),
        }),
      ).rejects.toThrow('Uploaded file is empty.');

      await expect(
        service.extractText({
          originalname: 'image.png',
          mimetype: 'image/png',
          size: 10,
          buffer: Buffer.from('png'),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('PDF repeated header/footer removal', () => {
    it('strips repeated headers and footers across pages while keeping pageNumber', async () => {
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      const getTextMock = jest.fn().mockResolvedValue({
        pages: [
          {
            num: 1,
            text: 'Acme Corp | Confidential Policy\nSection 1: Overview\nPage 1 of 4',
          },
          {
            num: 2,
            text: 'Acme Corp | Confidential Policy\nSection 2: Leave Policy\nPage 2 of 4',
          },
          {
            num: 3,
            text: 'Acme Corp | Confidential Policy\nSection 3: Security\nPage 3 of 4',
          },
          {
            num: 4,
            text: 'Acme Corp | Confidential Policy\nSection 4: Conduct\nPage 4 of 4',
          },
        ],
        text: '',
      });
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const result = await service.extractText({
        originalname: 'policy.pdf',
        mimetype: 'application/pdf',
        size: 128,
        buffer: Buffer.from('%PDF-1.4 sample'),
      });

      expect(result.pages).toHaveLength(4);
      expect(result.pages?.[0]).toEqual({
        pageNumber: 1,
        text: 'Section 1: Overview',
      });
      expect(result.pages?.[2]).toEqual({
        pageNumber: 3,
        text: 'Section 3: Security',
      });
      expect(result.text).not.toContain('Acme Corp | Confidential Policy');
      expect(result.text).not.toContain('Page 1 of 4');
    });
  });
});
