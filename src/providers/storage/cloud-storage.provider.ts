import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v2 as cloudinary } from 'cloudinary';
import type { AppConfig } from '../../config/configuration.js';
import { type LocalStorageProvider, newFileKey } from './local-storage.provider.js';
import type {
  StorageProvider,
  StoredFile,
  UploadInput,
} from './storage.interface.js';

/**
 * Photos go to Cloudinary (public) and documents to a private S3 bucket.
 * Whichever of the two has no keys yet keeps using this server's disk.
 */
export class CloudStorageProvider implements StorageProvider {
  private readonly s3: S3Client | null;

  constructor(
    private readonly config: AppConfig,
    private readonly local: LocalStorageProvider,
  ) {
    const { bucket, region, accessKeyId, secretAccessKey } = config.aws;
    this.s3 = bucket
      ? new S3Client({
          region,
          // Without keys the SDK uses the server's own AWS role.
          credentials: accessKeyId ? { accessKeyId, secretAccessKey } : undefined,
        })
      : null;
    const m = /^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/.exec(config.cloudinaryUrl);
    if (config.cloudinaryUrl && !m) {
      throw new Error('CLOUDINARY_URL must look like cloudinary://KEY:SECRET@NAME');
    }
    if (m) {
      cloudinary.config({
        api_key: m[1],
        api_secret: m[2],
        cloud_name: m[3],
        secure: true,
      });
    }
  }

  async upload(input: UploadInput): Promise<StoredFile> {
    const isPublic = input.bucket === 'photos' || input.bucket === 'attachments';
    if (isPublic) {
      if (!this.config.cloudinaryUrl) return this.local.upload(input);
      const res = await cloudinary.uploader.upload(
        `data:${input.mimeType};base64,${input.buffer.toString('base64')}`,
        { folder: `vocation/${input.bucket}`, resource_type: 'image' },
      );
      return {
        key: res.public_id,
        url: res.secure_url,
        mimeType: input.mimeType,
        sizeBytes: input.buffer.length,
      };
    }
    if (!this.s3) return this.local.upload(input);
    const key = newFileKey(input);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.aws.bucket,
        Key: key,
        Body: input.buffer,
        ContentType: input.mimeType,
        ServerSideEncryption: 'AES256',
      }),
    );
    return {
      key,
      url: '',
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
    };
  }

  async getSignedUrl(key: string, expiresInSeconds = 900): Promise<string> {
    if (!this.s3) return this.local.getSignedUrl(key, expiresInSeconds);
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.config.aws.bucket, Key: key }),
      { expiresIn: expiresInSeconds },
    );
  }
}
