// Transcrição de áudio 100% local (whisper.cpp). Um áudio por vez para poupar RAM.
import { execFile } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { dataDir } from './db.js';

const run = promisify(execFile);
const MODEL = join(dataDir, 'models', 'ggml-small-q5_1.bin');
const BINARIES = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'];

let chain = Promise.resolve();

export function transcriberAvailable() {
  return existsSync(MODEL) && BINARIES.some((b) => existsSync(b));
}

/** Transcreve um arquivo de áudio (ogg/opus/mp3...). Resolve com o texto ou '' se indisponível. */
export function transcribe(file) {
  const job = chain.then(async () => {
    if (!transcriberAvailable()) return '';
    const bin = BINARIES.find((b) => existsSync(b));
    const wav = `${file}.wav`;
    try {
      await run('/opt/homebrew/bin/ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-ar', '16000', '-ac', '1', wav], {
        timeout: 60000,
      });
      const { stdout } = await run(bin, ['-m', MODEL, '-l', 'pt', '-nt', '-np', '-t', '4', '-f', wav], {
        timeout: 180000,
        maxBuffer: 1024 * 1024,
      });
      return stdout.replace(/\s+/g, ' ').trim();
    } finally {
      try {
        unlinkSync(wav);
      } catch {
        /* ok */
      }
    }
  });
  chain = job.catch(() => {});
  return job;
}
