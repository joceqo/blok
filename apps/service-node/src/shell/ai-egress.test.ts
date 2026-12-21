import { describe, expect, it } from 'vitest';
import { redactAiSecrets } from './ai-egress.ts';

describe('chat text egress', () => {
  it.each([
    'Écris à alice@example.test [1].', 'Le 28/11/2026, Léa valide 3 200 €.',
    'Le badge RH-2026-007 est en attente.', 'Téléphone de démonstration : +1 202 555 0136',
    'Le projet task-migration-des-documents-vers-blok avance.', 'Frontend : pk_test_' + 'A1b2'.repeat(6),
    'La variable OPENAI_API_KEY doit être définie.', 'Consulte [2, 3] pour les détails.',
    '192.0.2.15 est une adresse de documentation.', 'Référence 123 45 6789', 'Montant € 0,99', 'Exemple sk-...',
  ])('preserves ordinary text verbatim: %s', text => {
    expect(redactAiSecrets(text)).toBe(text);
  });

  it.each([
    'sk-' + 'aB12'.repeat(12), 'sk-proj-' + 'aB12'.repeat(13), 'sk-svcacct-' + 'aB12'.repeat(13),
    'sk-admin-' + 'aB12'.repeat(13), 'sk-ant-api03-' + 'aB12'.repeat(12),
    'ghp_' + 'aB12'.repeat(9), 'ghs_' + 'aB12'.repeat(9), 'github_pat_' + 'aB12'.repeat(20),
  ])('replaces only a credential-shaped value', token => {
    const text = 'Écris à Léa [1]. Clé `' + token + '`.';
    expect(redactAiSecrets(text)).toBe('Écris à Léa [1]. Clé `[clé masquée]`.');
  });
});
