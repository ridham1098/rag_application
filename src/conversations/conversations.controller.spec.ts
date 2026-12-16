import { Test, TestingModule } from '@nestjs/testing';
import { type AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const AUTH_USER: AuthenticatedUser = {
  userId: '22222222-2222-4222-8222-222222222222',
  email: 'user@example.com',
  name: null,
  role: 'employee',
  mustChangePassword: false,
  profilePicture: null,
};

describe('ConversationsController', () => {
  let controller: ConversationsController;
  let conversationsService: {
    create: jest.Mock;
    findAll: jest.Mock;
    findOne: jest.Mock;
    sendMessage: jest.Mock;
    remove: jest.Mock;
  };

  beforeEach(async () => {
    conversationsService = {
      create: jest.fn().mockResolvedValue({ id: CONV_ID }),
      findAll: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({ id: CONV_ID, messages: [] }),
      sendMessage: jest.fn().mockResolvedValue({}),
      remove: jest.fn().mockResolvedValue({ deleted: true, id: CONV_ID }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ConversationsController],
      providers: [
        {
          provide: ConversationsService,
          useValue: conversationsService,
        },
      ],
    }).compile();

    controller = module.get<ConversationsController>(ConversationsController);
  });

  it('forwards authenticated userId for create, findAll, findOne, sendMessage, and remove', async () => {
    await controller.create(AUTH_USER, { title: 'Test' });
    expect(conversationsService.create).toHaveBeenCalledWith(
      { title: 'Test' },
      AUTH_USER.userId,
    );

    await controller.findAll(AUTH_USER);
    expect(conversationsService.findAll).toHaveBeenCalledWith(AUTH_USER.userId);

    await controller.findOne(CONV_ID, AUTH_USER);
    expect(conversationsService.findOne).toHaveBeenCalledWith(
      CONV_ID,
      AUTH_USER.userId,
    );

    await controller.sendMessage(
      CONV_ID,
      { query: 'Hello', topK: 3 },
      AUTH_USER,
    );
    expect(conversationsService.sendMessage).toHaveBeenCalledWith(
      CONV_ID,
      { query: 'Hello', topK: 3 },
      AUTH_USER.userId,
    );

    await controller.remove(CONV_ID, AUTH_USER);
    expect(conversationsService.remove).toHaveBeenCalledWith(
      CONV_ID,
      AUTH_USER.userId,
    );
  });
});
