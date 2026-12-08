import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import { dirname, join } from 'path';
import type { AppConfig } from '../../config/configuration.js';
import type {
  StorageProvider,
  StoredFile,
  UploadInput,
} from './storage.interface.js';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

/** The file name is always ours: nothing from the uploaded name is kept. */
export const newFileKey = (input: UploadInput) =>
  `${input.bucket}/${randomUUID()}${EXTENSIONS[input.mimeType] ?? ''}`;

export const KEY_PATTERN =
  /^(documents|reports|receipts)\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

function signature(secret: string, key: string, expires: number): string {
  return createHmac('sha256', secret).update(`${key}:${expires}`).digest('hex');
}

export function fileLinkValid(
  secret: string,
  key: string,
  expires: number,
  given: string,
): boolean {
  if (!KEY_PATTERN.test(key) || !(expires * 1000 > Date.now())) return false;
  const a = Buffer.from(signature(secret, key, expires));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Files on this server's disk, under ./storage. */
export class LocalStorageProvider implements StorageProvider {
  constructor(
    private readonly config: Pick<AppConfig, 'apiUrl' | 'fileSigningSecret'>,
  ) {}

  async upload(input: UploadInput): Promise<StoredFile> {
    const key = newFileKey(input);
    const path = join(process.cwd(), 'storage', key);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, input.buffer);
    return {
      key,
      url: `${this.config.apiUrl.replace(/\/$/, '')}/storage/${key}`,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
    };
  }

  /** A link through the site that stops working when it expires. */
  async getSignedUrl(key: string, expiresInSeconds = 900): Promise<string> {
    const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const sig = signature(this.config.fileSigningSecret, key, expires);
    return `/api/files/${key}?expires=${expires}&sig=${sig}`;
  }
}
