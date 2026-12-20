import { IsIn } from 'class-validator';
import { type UserRole } from '../../entities';

export class UpdateUserRoleDto {
  @IsIn(['super_admin', 'admin', 'employee'])
  role: UserRole;
}
