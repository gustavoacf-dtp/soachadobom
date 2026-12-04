import { spawn, type ChildProcess } from 'node:child_process';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  shell?: boolean;
}
export type Run = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** Roda um comando até o fim e devolve o código e a saída. Nunca lança: falha vira `code: -1`. */
export const runCommand: Run = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timer: NodeJS.Timeout | undefined;
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, shell: opts.shell, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout, stderr: String((e as Error).message) });
      return;
    }
    if (opts.timeoutMs) timer = setTimeout(() => child.kill(), opts.timeoutMs);
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });

export interface ManagedOptions {
  name: string;
  spawn: () => ChildProcess;
  log: (message: string) => void;
  /** Cada linha que o processo escreve (saída e erro). */
  onLine?: (line: string) => void;
  onExit?: (info: { code: number | null; uptimeMs: number }) => void;
  /** Pede ao processo que termine sozinho (ex.: mensagem IPC). Sem isto, usa kill(). */
  askToStop?: (child: ChildProcess) => void;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  /** Quanto tempo no ar faz o processo contar como "estável" (zera a espera entre tentativas). */
  stableMs?: number;
}

/** Mantém um processo no ar: se ele cair, sobe de novo com espera crescente (1 s, 2 s, 4 s... até 30 s). */
export class ManagedProcess {
  private child: ChildProcess | null = null;
  private startedAt = 0;
  private wanted = false;
  private timer: NodeJS.Timeout | null = null;
  private backoff: number;
  private readonly minBackoff: number;
  private readonly maxBackoff: number;
  private readonly stableMs: number;
  private readonly o: ManagedOptions;

  constructor(options: ManagedOptions) {
    this.o = options;
    this.minBackoff = options.minBackoffMs ?? 1000;
    this.maxBackoff = options.maxBackoffMs ?? 30_000;
    this.stableMs = options.stableMs ?? 60_000;
    this.backoff = this.minBackoff;
  }

  get running(): boolean {
    return this.child !== null;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.backoff = this.minBackoff;
    this.launch();
  }

  private launch(): void {
    this.timer = null;
    if (!this.wanted || this.child) return;
    let child: ChildProcess;
    try {
      child = this.o.spawn();
    } catch (e) {
      this.o.log(`${this.o.name}: não consegui iniciar (${(e as Error).message}).`);
      this.scheduleRelaunch();
      return;
    }
    this.child = child;
    this.startedAt = Date.now();
    this.pipe(child.stdout);
    this.pipe(child.stderr);

    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      const uptimeMs = Date.now() - this.startedAt;
      this.child = null;
      if (uptimeMs >= this.stableMs) this.backoff = this.minBackoff;
      this.o.log(`${this.o.name} terminou (código ${code}) depois de ${Math.round(uptimeMs / 1000)} s.`);
      this.o.onExit?.({ code, uptimeMs });
      if (this.wanted) this.scheduleRelaunch();
    };
    child.on('exit', (code) => finish(code));
    child.on('error', (err) => {
      this.o.log(`${this.o.name}: ${err.message}`);
      if (child.pid === undefined) finish(-1); // não chegou a iniciar (ex.: programa não encontrado)
    });
  }

  private pipe(stream: NodeJS.ReadableStream | null | undefined): void {
    if (!stream) return;
    let rest = '';
    stream.on('data', (chunk) => {
      rest += chunk.toString();
      const lines = rest.split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.o.onLine?.(line);
    });
    stream.on('end', () => {
      if (rest.trim()) this.o.onLine?.(rest);
      rest = '';
    });
  }

  private scheduleRelaunch(): void {
    if (this.timer) return;
    const wait = this.backoff;
    this.backoff = Math.min(this.backoff * 2, this.maxBackoff);
    this.o.log(`${this.o.name}: tentando de novo em ${Math.round(wait / 1000)} s.`);
    this.timer = setTimeout(() => this.launch(), wait);
  }

  /** Derruba o processo e deixa o ciclo normal subir outro logo em seguida. */
  restart(): void {
    this.backoff = this.minBackoff;
    this.child?.kill();
  }

  /** Para de vez (não sobe de novo até um novo start()) e espera o processo terminar. */
  async stop(graceMs = 15_000): Promise<void> {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const hard = setTimeout(() => {
        child.kill('SIGKILL');
        setTimeout(resolve, 1000).unref();
      }, graceMs);
      hard.unref();
      child.once('exit', () => {
        clearTimeout(hard);
        resolve();
      });
      if (this.o.askToStop) this.o.askToStop(child);
      else child.kill();
    });
  }
}
