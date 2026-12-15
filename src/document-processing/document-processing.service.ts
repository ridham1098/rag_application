import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CsvError, parse as parseCsv } from 'csv-parse/sync';
import mammoth from 'mammoth';
import { extname } from 'node:path';
import {
  FormatError,
  InvalidPDFException,
  PasswordException,
  PDFParse,
} from 'pdf-parse';

export interface UploadedDocumentFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export type SupportedDocumentFormat = 'pdf' | 'docx' | 'txt' | 'csv';

export interface ExtractedPageText {
  pageNumber: number;
  text: string;
}

export interface ExtractedDocumentText {
  text: string;
  format: SupportedDocumentFormat;
  characterCount: number;
  pageCount?: number;
  pages?: ExtractedPageText[];
}

const ALLOWED_EXTENSION_MIMES: Record<string, readonly string[]> = {
  '.pdf': ['application/pdf'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'application/csv', 'application/vnd.ms-excel'],
};

const EXTENSION_TO_FORMAT: Record<string, SupportedDocumentFormat> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.csv': 'csv',
};

const PDF_SIGNATURE = Buffer.from('%PDF-');
const PDF_HEADER_SEARCH_LIMIT = 1024;
const DOCX_CORRUPT_ERROR_PATTERN =
  /corrupt|zip|central directory|end of central|not a valid|malformed|invalid/i;

/**
 * Validates that an uploaded file has a supported extension (PDF, DOCX, TXT, CSV)
 * and a compatible MIME type.
 */
export function isSupportedDocumentFile(
  filename: string,
  mimetype: string,
): boolean {
  const ext = extname(filename).toLowerCase();
  const allowedMimes = ALLOWED_EXTENSION_MIMES[ext];
  if (!allowedMimes) {
    return false;
  }
  return (
    allowedMimes.includes(mimetype) || mimetype === 'application/octet-stream'
  );
}

@Injectable()
export class DocumentProcessingService {
  private readonly logger = new Logger(DocumentProcessingService.name);

  /**
   * Validates file metadata, file signature, and extracts readable text from PDF,
   * DOCX, TXT, or CSV buffers. Kept separate from chunking and embeddings.
   */
  async extractText(
    file: UploadedDocumentFile | undefined,
  ): Promise<ExtractedDocumentText> {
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

    const format = this.resolveFormat(file.originalname);
    this.validateFileSignature(format, file.buffer);

    let rawText: string;
    let pageCount: number | undefined;
    let pages: ExtractedPageText[] | undefined;

    switch (format) {
      case 'pdf': {
        const pdfResult = await this.extractPdf(file.buffer);
        rawText = pdfResult.text;
        pageCount = pdfResult.pageCount;
        pages = pdfResult.pages;
        break;
      }
      case 'docx':
        rawText = await this.extractDocx(file.buffer);
        break;
      case 'txt':
        rawText = this.extractTxt(file.buffer);
        break;
      case 'csv':
        rawText = this.extractCsv(file.buffer);
        break;
    }

    const normalizedText = this.normalizeText(rawText);
    if (!normalizedText) {
      if (format === 'pdf') {
        throw new UnprocessableEntityException(
          'No selectable text found in PDF. This appears to be a scanned or image-only PDF, which requires OCR support.',
        );
      }
      throw new UnprocessableEntityException(
        'No readable text could be extracted from the uploaded file.',
      );
    }

    return {
      text: normalizedText,
      format,
      characterCount: normalizedText.length,
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(pages && pages.length > 0 ? { pages } : {}),
    };
  }

  private resolveFormat(filename: string): SupportedDocumentFormat {
    const ext = extname(filename).toLowerCase();
    const format = EXTENSION_TO_FORMAT[ext];
    if (!format) {
      throw new BadRequestException(
        'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
      );
    }
    return format;
  }

  /**
   * Verifies magic bytes / encoding so renamed or binary files are rejected
   * before invoking format parsers.
   */
  private validateFileSignature(
    format: SupportedDocumentFormat,
    buffer: Buffer,
  ): void {
    switch (format) {
      case 'pdf': {
        const headerSlice = buffer.subarray(
          0,
          Math.min(buffer.length, PDF_HEADER_SEARCH_LIMIT),
        );
        if (!headerSlice.includes(PDF_SIGNATURE)) {
          throw new BadRequestException(
            'Invalid PDF file signature. The file does not appear to be a valid PDF.',
          );
        }
        break;
      }
      case 'docx': {
        const isZipSignature =
          buffer.length >= 4 &&
          buffer[0] === 0x50 &&
          buffer[1] === 0x4b &&
          (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
          (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08);
        if (!isZipSignature) {
          throw new BadRequestException(
            'Invalid DOCX file signature. The file does not appear to be a valid DOCX archive.',
          );
        }
        break;
      }
      case 'txt':
      case 'csv': {
        if (buffer.includes(0x00)) {
          throw new BadRequestException(
            `Invalid ${format.toUpperCase()} file. Binary content is not allowed.`,
          );
        }
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        } catch {
          throw new BadRequestException(
            `Invalid ${format.toUpperCase()} file encoding. Expected valid UTF-8 text.`,
          );
        }
        break;
      }
    }
  }

  private async extractPdf(
    buffer: Buffer,
  ): Promise<{ text: string; pageCount: number; pages?: ExtractedPageText[] }> {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      const rawPages = Array.isArray(result.pages)
        ? result.pages
            .map((page) => ({
              pageNumber: page.num,
              text: this.normalizeText(page.text ?? ''),
            }))
            .filter((page) => page.text.length > 0)
        : undefined;

      const pages = rawPages
        ? this.stripRepeatedHeadersAndFooters(rawPages)
        : undefined;

      const text =
        pages && pages.length > 0
          ? pages.map((page) => page.text).join('\n\n')
          : (result.text ?? '');

      return {
        text,
        pageCount: result.total,
        ...(pages && pages.length > 0 ? { pages } : {}),
      };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      if (error instanceof PasswordException) {
        throw new UnprocessableEntityException(
          'Password-protected PDF files are not supported.',
        );
      }
      if (
        error instanceof InvalidPDFException ||
        error instanceof FormatError
      ) {
        throw new BadRequestException(
          `Invalid or corrupted PDF file: ${error.message}`,
        );
      }
      this.logger.error(
        'Unexpected internal error while parsing PDF file',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Failed to parse PDF file due to an internal error.',
      );
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }

  private async extractDocx(buffer: Buffer): Promise<string> {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return result.value ?? '';
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (DOCX_CORRUPT_ERROR_PATTERN.test(message)) {
        throw new BadRequestException(
          `Invalid or corrupted DOCX file: ${message}`,
        );
      }
      this.logger.error(
        'Unexpected internal error while parsing DOCX file',
        error instanceof Error ? error.stack : message,
      );
      throw new InternalServerErrorException(
        'Failed to parse DOCX file due to an internal error.',
      );
    }
  }

  private extractTxt(buffer: Buffer): string {
    return buffer.toString('utf8');
  }

  private extractCsv(buffer: Buffer): string {
    try {
      const content = buffer.toString('utf8').replace(/^\uFEFF/, '');
      const records = parseCsv(content, {
        skip_empty_lines: true,
        relax_column_count: true,
      }) as string[][];

      const lines = records
        .filter((row) => row.some((cell) => cell.trim().length > 0))
        .map((row) => row.map((cell) => cell.trim()).join(' | '));

      return lines.join('\n');
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      if (error instanceof CsvError) {
        throw new BadRequestException(`Invalid CSV format: ${error.message}`);
      }
      this.logger.error(
        'Unexpected internal error while parsing CSV file',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Failed to parse CSV file due to an internal error.',
      );
    }
  }

  private stripRepeatedHeadersAndFooters(
    pages: ExtractedPageText[],
  ): ExtractedPageText[] {
    if (pages.length < 3) {
      return pages;
    }

    const minOccurrences = Math.max(3, Math.ceil(pages.length * 0.5));
    const headerCounts = new Map<string, number>();
    const footerCounts = new Map<string, number>();

    const pageLinesList = pages.map((page) =>
      page.text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );

    for (const lines of pageLinesList) {
      const topKeys = new Set(
        lines
          .slice(0, 2)
          .map((line) => this.normalizeHeaderFooterKey(line))
          .filter((key): key is string => key !== null),
      );
      for (const key of topKeys) {
        headerCounts.set(key, (headerCounts.get(key) ?? 0) + 1);
      }

      const bottomKeys = new Set(
        lines
          .slice(-2)
          .map((line) => this.normalizeHeaderFooterKey(line))
          .filter((key): key is string => key !== null),
      );
      for (const key of bottomKeys) {
        footerCounts.set(key, (footerCounts.get(key) ?? 0) + 1);
      }
    }

    const repeatedHeaders = new Set(
      [...headerCounts.entries()]
        .filter(([, count]) => count >= minOccurrences)
        .map(([key]) => key),
    );
    const repeatedFooters = new Set(
      [...footerCounts.entries()]
        .filter(([, count]) => count >= minOccurrences)
        .map(([key]) => key),
    );

    if (repeatedHeaders.size === 0 && repeatedFooters.size === 0) {
      return pages;
    }

    return pages
      .map((page, idx) => {
        const lines = [...pageLinesList[idx]];

        let removedTop = 0;
        while (lines.length > 0 && removedTop < 2) {
          const key = this.normalizeHeaderFooterKey(lines[0]);
          if (key && repeatedHeaders.has(key)) {
            lines.shift();
            removedTop += 1;
          } else {
            break;
          }
        }

        let removedBottom = 0;
        while (lines.length > 0 && removedBottom < 2) {
          const key = this.normalizeHeaderFooterKey(lines[lines.length - 1]);
          if (key && repeatedFooters.has(key)) {
            lines.pop();
            removedBottom += 1;
          } else {
            break;
          }
        }

        return {
          pageNumber: page.pageNumber,
          text: this.normalizeText(lines.join('\n')),
        };
      })
      .filter((page) => page.text.length > 0);
  }

  private normalizeHeaderFooterKey(line: string): string | null {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.length > 140) {
      return null;
    }

    const normalized = trimmed
      .toLowerCase()
      .replace(/\bpage\s+\d+(\s+of\s+\d+)?\b/gi, 'page #')
      .replace(/\b\d+\s*\/\s*\d+\b/g, '#/#')
      .replace(/\b\d+\b/g, '#')
      .replace(/\s+/g, ' ')
      .trim();

    if (normalized === '#' || normalized === '#/#') {
      return normalized;
    }

    return normalized.length >= 3 ? normalized : null;
  }

  private normalizeText(text: string): string {
    return text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}
