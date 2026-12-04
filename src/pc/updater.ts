import fs from 'node:fs';
import type { Run } from './managed.ts';

export interface UpdatePlan {
  from: string;
  to: string;
  files: string[];
}
export type CheckResult =
  | { status: 'current' }
  | { status: 'available'; plan: UpdatePlan }
  | { status: 'skipped'; reason: string }
  | { status: 'error'; message: string };

export interface GitOptions {
  git: string;
  cwd: string;
  remote?: string;
  branch?: string;
}

const firstLine = (text: string) => text.trim().split(/\r?\n/)[0] ?? '';

/** Mudou algo que exige `npm ci` (dependências ou o patch do Baileys)? */
export const needsInstall = (files: string[]) => files.some((f) => /^(package\.json|package-lock\.json|patches\/)/.test(f));

/** Mudou o próprio supervisor (ou o que ele importa)? Aí ele precisa reiniciar para valer. */
export const touchesSupervisor = (files: string[]) => files.some((f) => /^(src\/pc\/|src\/config\.ts|scripts\/)/.test(f));

/**
 * Vê se há versão nova no GitHub, sem mexer em nada. Só aceita quando dá para avançar sem risco:
 * mesma branch, sem alterações locais não salvas, sem commits locais que o GitHub não tem, e a versão
 * nova não pode ser uma que já falhou antes aqui.
 */
export async function checkForUpdate(run: Run, o: GitOptions & { blocked?: string[] }): Promise<CheckResult> {
  const remote = o.remote ?? 'origin';
  const branch = o.branch ?? 'main';
  const git = (...args: string[]) => run(o.git, args, { cwd: o.cwd, timeoutMs: 60_000 });

  const fetched = await git('fetch', '--quiet', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`);
  if (fetched.code !== 0) return { status: 'error', message: `não consegui consultar o GitHub (${firstLine(fetched.stderr) || 'sem detalhe'})` };

  const [head, target, current] = await Promise.all([git('rev-parse', 'HEAD'), git('rev-parse', `${remote}/${branch}`), git('rev-parse', '--abbrev-ref', 'HEAD')]);
  if (head.code !== 0 || target.code !== 0) return { status: 'error', message: 'não consegui ler as versões do git' };
  const from = head.stdout.trim();
  const to = target.stdout.trim();
  if (from === to) return { status: 'current' };

  if (current.stdout.trim() !== branch) return { status: 'skipped', reason: `o PC está na branch "${current.stdout.trim()}", não em "${branch}"` };
  if (o.blocked?.includes(to)) return { status: 'skipped', reason: `a versão ${to.slice(0, 7)} já falhou neste PC e foi desfeita` };

  const ancestor = await git('merge-base', '--is-ancestor', 'HEAD', `${remote}/${branch}`);
  if (ancestor.code !== 0) return { status: 'skipped', reason: 'o PC tem commits que o GitHub ainda não tem (ou divergiram); faça o push ou resolva' };

  const dirty = await git('status', '--porcelain', '--untracked-files=no');
  if (dirty.code !== 0 || dirty.stdout.trim()) return { status: 'skipped', reason: 'há alterações locais ainda não salvas num commit' };

  const diff = await git('diff', '--name-only', 'HEAD', `${remote}/${branch}`);
  if (diff.code !== 0) return { status: 'error', message: 'não consegui listar os arquivos que mudaram' };
  return { status: 'available', plan: { from, to, files: diff.stdout.split(/\r?\n/).filter(Boolean) } };
}

/** Avança para a versão nova (só "fast-forward": nunca cria commit de mistura nem apaga nada). */
export async function applyUpdate(run: Run, o: GitOptions, plan: UpdatePlan): Promise<{ ok: true } | { ok: false; message: string }> {
  const merged = await run(o.git, ['merge', '--ff-only', plan.to], { cwd: o.cwd, timeoutMs: 60_000 });
  return merged.code === 0 ? { ok: true } : { ok: false, message: firstLine(merged.stderr) || firstLine(merged.stdout) || 'git merge falhou' };
}

/** Volta para a versão que funcionava. Só é chamada logo depois de um avanço, com a árvore limpa. */
export async function rollback(run: Run, o: GitOptions, sha: string): Promise<boolean> {
  const reset = await run(o.git, ['reset', '--hard', sha], { cwd: o.cwd, timeoutMs: 60_000 });
  return reset.code === 0;
}

/** Versões que falharam neste PC (guardadas em arquivo para valer depois de reiniciar). */
export function loadBlocked(file: string): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}
export function saveBlocked(file: string, list: string[]): void {
  fs.writeFileSync(file, JSON.stringify(list.slice(-20)));
}
