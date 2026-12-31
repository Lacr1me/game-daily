import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { parseArgs } from 'node:util';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export function validatePng3840(buffer, label = 'PNG') {
  const fail = (code, message) => { throw Object.assign(new Error(`${label} ${message}`), { code }); };
  if (buffer.length <= 24) fail('PNG_EMPTY', 'PNG 文件不能为空');
  if (!buffer.subarray(0, 8).equals(pngSignature)) fail('PNG_SIGNATURE_INVALID', '必须是有效 PNG');
  const width = buffer.readUInt32BE(16);
  if (width !== 3840) fail('PNG_WIDTH_INVALID', `PNG 宽度必须为 3840px，当前为 ${width}px`);
}

// The caller owns the directory and mutation lock. Keep failed publication stages for recovery.
export async function writeFileAtomic(file, bytes, { beforeRename, retainStaged = false } = {}) {
  const staged = `${file}.${randomUUID()}.${retainStaged ? 'staged' : 'tmp'}`;
  const handle = await open(staged, 'wx');
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await beforeRename?.();
    await rename(staged, file);
  } catch (error) {
    if (!retainStaged) await rm(staged, { force: true });
    throw error;
  }
}

export function writeJsonAtomic(file, value, options) {
  return writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', options);
}

// String options require a value. Only explicitly declared boolean flags may stand alone.
export function parseCliArgs(argv, { strings = [], booleans = [] } = {}) {
  const options = Object.create(null);
  for (const name of strings) options[name] = { type: 'string' };
  for (const name of booleans) options[name] = { type: 'boolean' };
  const { values, tokens } = parseArgs({ args: argv, options, tokens: true, strict: true, allowPositionals: false });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`Duplicate option --${token.name}`);
    if (typeof token.value === 'string' && !token.value.trim()) throw new Error(`Missing value for --${token.name}`);
    seen.add(token.name);
  }
  return values;
}
