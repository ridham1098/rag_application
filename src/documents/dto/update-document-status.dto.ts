import { IsEnum } from 'class-validator';
import { DocumentStatus } from '../../entities';

export class UpdateDocumentStatusDto {
  @IsEnum(DocumentStatus)
  status: DocumentStatus;
}
