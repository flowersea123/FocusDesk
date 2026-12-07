// Preserve the existing macOS release command while sharing target-aware assembly.
import path from 'node:path';
import { packageOutlook } from './package-component.mjs';
if (!process.argv[2] || process.argv.length !== 3 || process.platform !== 'darwin')
  throw new Error('Usage on macOS: node package-macos.mjs <new backend/optional-outlook directory>');
await packageOutlook({ destination: path.resolve(process.argv[2]), platform: 'darwin', arch: process.arch });
