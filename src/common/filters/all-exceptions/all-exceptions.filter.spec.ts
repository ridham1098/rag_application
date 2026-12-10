import {
  Controller,
  Get,
  HttpStatus,
  type INestApplication,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { type App } from 'supertest/types';
import { AllExceptionsFilter } from './all-exceptions.filter';

@Controller('test-errors')
class TestErrorController {
  @Get('unexpected')
  throwUnexpected(): never {
    throw new Error('Simulated unexpected database crash');
  }

  @Get('non-error')
  throwNonError(): never {
    throw new TypeError('Unexpected null dereference');
  }
}

describe('AllExceptionsFilter (HTTP 500 & 404)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const moduleRef = await Test.createTestingModule({
      controllers: [TestErrorController],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('converts unexpected Error into a safe 500 response without leaking details', async () => {
    const res = await request(app.getHttpServer())
      .get('/test-errors/unexpected')
      .expect(HttpStatus.INTERNAL_SERVER_ERROR);

    expect(res.body).toEqual({
      statusCode: 500,
      timestamp: expect.any(String),
      path: '/test-errors/unexpected',
      message: 'Internal server error',
    });
    expect(JSON.stringify(res.body)).not.toContain(
      'Simulated unexpected database crash',
    );
  });

  it('converts TypeError into a safe 500 response', async () => {
    const res = await request(app.getHttpServer())
      .get('/test-errors/non-error')
      .expect(HttpStatus.INTERNAL_SERVER_ERROR);

    expect(res.body).toEqual({
      statusCode: 500,
      timestamp: expect.any(String),
      path: '/test-errors/non-error',
      message: 'Internal server error',
    });
  });

  it('formats unknown routes (404) with statusCode, timestamp, path, and message', async () => {
    const res = await request(app.getHttpServer())
      .get('/invalid-route-test')
      .expect(HttpStatus.NOT_FOUND);

    expect(res.body).toEqual({
      statusCode: 404,
      timestamp: expect.any(String),
      path: '/invalid-route-test',
      message: {
        message: 'Cannot GET /invalid-route-test',
        error: 'Not Found',
        statusCode: 404,
      },
    });
  });
});
