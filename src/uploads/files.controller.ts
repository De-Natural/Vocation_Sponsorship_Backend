import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { join } from 'path';
import { Public } from '../common/index.js';
import { AppException } from '../common/http/app-exception.js';
import { APP_CONFIG, type AppConfig } from '../config/configuration.js';
import { fileLinkValid } from '../providers/storage/local-storage.provider.js';

/**
 * Private files kept on this server (verification documents). Public only in
 * the sense that the signed link, which staff get and which soon expires,
 * is the permission: a browser tab can't send a login token.
 */
@Controller('files')
export class FilesController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Public()
  @Get(':bucket/:name')
  file(
    @Param('bucket') bucket: string,
    @Param('name') name: string,
    @Query('expires') expires: string,
    @Query('sig') sig: string,
    @Res() res: Response,
  ): void {
    const key = `${bucket}/${name}`;
    if (
      !fileLinkValid(
        this.config.fileSigningSecret,
        key,
        Number(expires),
        String(sig ?? ''),
      )
    ) {
      throw AppException.forbidden(
        'This link has expired. Reload the page to get a new one.',
        'LINK_EXPIRED',
      );
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(join(process.cwd(), 'storage', key), (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }
}
