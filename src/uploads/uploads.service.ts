import { Inject, Injectable } from '@nestjs/common';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
  StorageBucket,
  StoredFile,
} from '../providers/storage/storage.interface.js';
import { AppException } from '../common/http/app-exception.js';

/** Per-bucket validation rules (PRD §6 File Upload table). */
interface UploadRule {
  maxBytes: number;
  mimeTypes: string[];
}

const RULES: Record<StorageBucket, UploadRule> = {
  photos: {
    maxBytes: 5 * 1024 * 1024, // 5 MB
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  },
  attachments: {
    maxBytes: 8 * 1024 * 1024, // 8 MB
    mimeTypes: ['image/jpeg', 'image/png'],
  },
  documents: {
    maxBytes: 20 * 1024 * 1024, // 20 MB
    mimeTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
  },
  receipts: { maxBytes: 2 * 1024 * 1024, mimeTypes: ['application/pdf'] },
  reports: { maxBytes: 10 * 1024 * 1024, mimeTypes: ['application/pdf'] },
};

export interface IncomingFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** The real type of a JPEG, PNG, WebP or PDF, from its signature. */
export function sniffMimeType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

@Injectable()
export class UploadsService {
  constructor(
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async store(bucket: StorageBucket, file: IncomingFile): Promise<StoredFile> {
    if (!file || !file.buffer) {
      throw AppException.badRequest('No file provided', 'NO_FILE');
    }
    const rule = RULES[bucket];
    if (!rule.mimeTypes.includes(file.mimetype)) {
      throw AppException.badRequest(
        `Unsupported file type "${file.mimetype}". Allowed: ${rule.mimeTypes.join(', ')}`,
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }
    if (file.size > rule.maxBytes) {
      throw AppException.badRequest(
        `File too large. Max ${Math.round(rule.maxBytes / 1024 / 1024)} MB for ${bucket}.`,
        'FILE_TOO_LARGE',
      );
    }
    // Trust the file's own first bytes, not the type or name the browser sent.
    const actual = sniffMimeType(file.buffer);
    if (!actual || !rule.mimeTypes.includes(actual)) {
      throw AppException.badRequest(
        'This file is not a real image or PDF. Please choose another one.',
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }
    return this.storage.upload({
      bucket,
      mimeType: actual,
      buffer: file.buffer,
    });
  }

  /** Resolve a private-bucket key into a time-limited signed URL. */
  async signedUrl(key: string, expiresInSeconds = 900): Promise<string> {
    return this.storage.getSignedUrl(key, expiresInSeconds);
  }
}
