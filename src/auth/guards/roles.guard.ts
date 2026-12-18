import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type UserRole } from '../../entities';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { type AuthenticatedUser } from '../strategies/jwt.strategy';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    @Optional()
    private readonly reflector?: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector?.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();

    const userRole = request?.user?.role;
    if (userRole && requiredRoles.includes(userRole)) {
      return true;
    }

    throw new ForbiddenException(
      'You do not have permission to perform this action.',
    );
  }
}
