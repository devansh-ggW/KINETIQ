import { randomBytes } from 'node:crypto';

// Print once; never write credentials into the repository or a config file.
const token = `kt_${randomBytes(32).toString('base64url')}`;
process.stdout.write(`${token}\n`);
