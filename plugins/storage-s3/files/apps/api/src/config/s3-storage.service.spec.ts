import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it } from 'vitest';
import { S3StorageService } from './s3-storage.service';

/** The driver against a bucket answered over the wire, so the SDK reads S3's own answers. */
describe('S3StorageService', () => {
  let server: Server | undefined;

  async function storageOver(listener: RequestListener): Promise<S3StorageService> {
    const bucket = createServer(listener);
    server = bucket;
    await new Promise<void>((resolve) => bucket.listen(0, '127.0.0.1', resolve));
    const { port } = bucket.address() as AddressInfo;
    return new S3StorageService(
      new ConfigService({
        s3: {
          endpoint: `http://127.0.0.1:${port}`,
          bucket: 'files',
          accessKeyId: 'id',
          secretAccessKey: 'secret',
        },
      }),
    );
  }

  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it('reads an object back as its bytes', async () => {
    const asked: string[] = [];
    const storage = await storageOver((request, response) => {
      asked.push(`${request.method} ${request.url?.split('?')[0]}`);
      response.end(Buffer.from([0, 255, 7]));
    });

    await expect(storage.download('avatars/u/1.png')).resolves.toEqual(Buffer.from([0, 255, 7]));
    expect(asked).toEqual(['GET /files/avatars/u/1.png']);
  });

  it('rejects a key with nothing under it', async () => {
    const storage = await storageOver((_request, response) => {
      response.writeHead(404, { 'content-type': 'application/xml' });
      response.end('<?xml version="1.0"?><Error><Code>NoSuchKey</Code></Error>');
    });

    await expect(storage.download('gone.png')).rejects.toMatchObject({ name: 'NoSuchKey' });
  });

  it('deletes a key with nothing under it as a success, as the local driver does', async () => {
    const storage = await storageOver((_request, response) => {
      response.writeHead(204).end();
    });

    await expect(storage.delete('gone.png')).resolves.toBeUndefined();
  });
});
