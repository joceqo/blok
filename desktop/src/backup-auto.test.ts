import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutoBackup } from './backup-auto';

const DELAY = 120_000;
const RETRY = 60_000;

function harness(options: { enabled?: () => boolean; fails?: number } = {}) {
  let left = options.fails ?? 0;
  const saves: number[] = [];
  const auto = createAutoBackup({
    enabled: options.enabled ?? (() => true),
    delay: DELAY,
    retryDelay: RETRY,
    maxRetries: 3,
    async save() {
      saves.push(Date.now());
      if (left > 0) {
        left -= 1;
        throw new Error('Une page se synchronise encore.');
      }
    },
  });
  return { auto, saves };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createAutoBackup', () => {
  // Une sauvegarde lit toute la base et pousse un commit. Une par frappe
  // donnerait un dépôt où chaque phrase est une révision, et une machine qui
  // parle à GitHub sans arrêt pendant qu'on écrit.
  it('groups a burst of edits into a single backup', async () => {
    const { auto, saves } = harness();
    for (let i = 0; i < 20; i += 1) {
      auto.touch();
      vi.advanceTimersByTime(1000);
    }
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(saves).toHaveLength(1);
  });

  it('backs up again once new work has settled', async () => {
    const { auto, saves } = harness();
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(saves).toHaveLength(2);
  });

  // `capture` refuse de lire tant qu'une page se synchronise. Sans reprise,
  // quelqu'un qui pose son clavier juste après cette erreur ne serait jamais
  // sauvegardé : plus aucune frappe ne relancerait quoi que ce soit.
  it('tries again after a failure, with nobody typing', async () => {
    const { auto, saves } = harness({ fails: 1 });
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(saves).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETRY + DELAY);
    expect(saves).toHaveLength(2);
  });

  // Un dépôt durablement injoignable ne doit pas faire boucler la machine
  // jusqu'à la fin des temps.
  it('gives up after its budget of retries', async () => {
    const { auto, saves } = harness({ fails: 99 });
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(RETRY + DELAY);
    expect(saves).toHaveLength(4); // la première, puis trois reprises
  });

  it('gives a fresh budget to work done since', async () => {
    const { auto, saves } = harness({ fails: 99 });
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(RETRY + DELAY);
    expect(saves).toHaveLength(4);
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(RETRY + DELAY);
    expect(saves).toHaveLength(8);
  });

  it('writes nothing at all when the switch is off', async () => {
    const { auto, saves } = harness({ enabled: () => false });
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY * 10);
    expect(saves).toHaveLength(0);
  });

  // Couper l'interrupteur pendant l'attente annule ce qui allait partir.
  it('drops a backup the switch cancelled while it waited', async () => {
    let on = true;
    const saves: number[] = [];
    const auto = createAutoBackup({
      enabled: () => on,
      delay: DELAY,
      retryDelay: RETRY,
      maxRetries: 3,
      save: async () => { saves.push(Date.now()); },
    });
    auto.touch();
    on = false;
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(saves).toHaveLength(0);
  });

  // Deux `git commit` en même temps sur un dépôt se marchent dessus.
  it('never runs two backups at once', async () => {
    let running = 0;
    let overlapped = false;
    const auto = createAutoBackup({
      enabled: () => true,
      delay: DELAY,
      retryDelay: RETRY,
      maxRetries: 3,
      async save() {
        running += 1;
        if (running > 1) overlapped = true;
        await new Promise((resolve) => setTimeout(resolve, DELAY * 2));
        running -= 1;
      },
    });
    auto.touch();
    await vi.advanceTimersByTimeAsync(DELAY);
    void auto.flush();
    void auto.flush();
    await vi.advanceTimersByTimeAsync(DELAY * 6);
    expect(overlapped).toBe(false);
  });

  // À la fermeture, ce qui attend part tout de suite : sinon la dernière
  // demi-heure de travail reste dehors.
  it('backs up at once when asked to flush', async () => {
    const { auto, saves } = harness();
    auto.touch();
    await auto.flush();
    expect(saves).toHaveLength(1);
  });
});
