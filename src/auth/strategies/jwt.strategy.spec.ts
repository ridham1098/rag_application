import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from '../../entities';
import { JwtStrategy } from './jwt.strategy';

const USER_ID = '11111111-1111-4111-8111-111111111111';

describe('JwtStrategy', () => {
  let strategy: JwtStrategy;
  let userRepository: {
    findOne: jest.Mock;
  };

  beforeEach(async () => {
    userRepository = {
      findOne: jest.fn(),
    };

    const configService = {
      getOrThrow: jest.fn().mockReturnValue('test-jwt-secret'),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: configService,
        },
        {
          provide: getRepositoryToken(User),
          useValue: userRepository,
        },
      ],
    }).compile();

    strategy = module.get<JwtStrategy>(JwtStrategy);
  });

  it('returns AuthenticatedUser when payload user exists', async () => {
    userRepository.findOne.mockResolvedValueOnce(
      Object.assign(new User(), {
        id: USER_ID,
        email: 'user@example.com',
      }),
    );

    const result = await strategy.validate({
      sub: USER_ID,
      email: 'user@example.com',
    });

    expect(userRepository.findOne).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mustChangePassword: true,
        tokenVersion: true,
      },
    });
    expect(result).toEqual({
      userId: USER_ID,
      email: 'user@example.com',
      name: null,
      role: 'employee',
      mustChangePassword: false,
      profilePicture: null,
    });
  });

  it('throws UnauthorizedException when payload has no sub or user does not exist', async () => {
    await expect(
      strategy.validate({ sub: '', email: 'user@example.com' }),
    ).rejects.toThrow(UnauthorizedException);

    userRepository.findOne.mockResolvedValueOnce(null);
    await expect(
      strategy.validate({ sub: USER_ID, email: 'user@example.com' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
