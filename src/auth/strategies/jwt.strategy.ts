import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Repository } from 'typeorm';
import { User, type UserRole } from '../../entities';

export interface JwtPayload {
  sub: string;
  email: string;
  role?: UserRole;
  tokenVersion?: number;
}

export interface AuthenticatedUser {
  userId: string;
  email: string;
  name: string | null;
  role: UserRole;
  mustChangePassword: boolean;
  profilePicture: string | null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      algorithms: ['HS256'],
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (!payload?.sub) {
      throw new UnauthorizedException('Invalid authentication token.');
    }

    const user = await this.userRepository.findOne({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mustChangePassword: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User no longer exists.');
    }

    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      throw new UnauthorizedException(
        'Session has been invalidated. Please log in again.',
      );
    }

    const superAdminEmail = (
      process.env.SUPER_ADMIN_EMAIL || 'superadmin@ragapp.com'
    )
      .trim()
      .toLowerCase();

    return {
      userId: user.id,
      email: user.email,
      name: user.name ?? null,
      role:
        user.email.trim().toLowerCase() === superAdminEmail
          ? 'super_admin'
          : (user.role ?? 'employee'),
      mustChangePassword: Boolean(user.mustChangePassword),
      profilePicture: null,
    };
  }
}
